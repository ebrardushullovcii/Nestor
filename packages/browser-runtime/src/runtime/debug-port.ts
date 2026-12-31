import { setTimeout as waitForConnection } from "node:timers/promises";
import type { ChildProcess } from "node:child_process";
import {
  findRunningChromeDebugPortForUserDataDir,
  isTcpPortReachable,
  readDevToolsActivePort,
} from "../playwright-browser-runtime-utils";

export async function getDebuggerWebSocketUrl(
  debugPort: number,
): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {
      signal: AbortSignal.timeout(1_000),
    });

    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const webSocketDebuggerUrl = payload.webSocketDebuggerUrl;
    return typeof webSocketDebuggerUrl === "string" &&
      /^wss?:\/\//iu.test(webSocketDebuggerUrl)
      ? webSocketDebuggerUrl
      : null;
  } catch {
    return null;
  }
}

export async function isDebuggerEndpointReady(
  debugPort: number,
): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {
      signal: AbortSignal.timeout(1_000),
    });

    return response.ok;
  } catch {
    return false;
  }
}

function normalizeUserDataDir(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

async function isDebuggerEndpointOwnedByUserDataDir(
  debugPort: number,
  userDataDir: string,
): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {
      signal: AbortSignal.timeout(1_000),
    });

    if (!response.ok) {
      return false;
    }

    const payload = (await response.json()) as Record<string, unknown>;
    const normalizedUserDataDir = normalizeUserDataDir(userDataDir);
    const candidateUserDataDirs = [
      payload.userDataDir,
      payload.userDataDirPath,
      payload.browserUserDataDir,
      payload["User-Data-Dir"],
    ].flatMap((value) =>
      typeof value === "string" && value.trim().length > 0 ? [value] : [],
    );

    return candidateUserDataDirs.some(
      (candidate) => normalizeUserDataDir(candidate) === normalizedUserDataDir,
    );
  } catch {
    return false;
  }
}

export async function resolveBrowserDebugPort(
  preferredDebugPort: number,
  userDataDir: string,
): Promise<number> {
  const runningDebugPortForUserDataDir =
    await findRunningChromeDebugPortForUserDataDir(userDataDir);

  if (
    runningDebugPortForUserDataDir !== null &&
    (await isDebuggerEndpointReady(runningDebugPortForUserDataDir))
  ) {
    return runningDebugPortForUserDataDir;
  }

  const activeDebugPortFromProfile = await readDevToolsActivePort(userDataDir);

  if (
    activeDebugPortFromProfile !== null &&
    (await isDebuggerEndpointReady(activeDebugPortFromProfile))
  ) {
    return activeDebugPortFromProfile;
  }

  if (!(await isTcpPortReachable(preferredDebugPort))) {
    return preferredDebugPort;
  }

  if (!(await isDebuggerEndpointReady(preferredDebugPort))) {
    for (
      let candidatePort = preferredDebugPort + 1;
      candidatePort < preferredDebugPort + 20;
      candidatePort += 1
    ) {
      if (!(await isTcpPortReachable(candidatePort))) {
        return candidatePort;
      }
    }

    throw new Error(
      `Remote debugging port ${preferredDebugPort} is occupied by a non-Chrome process. Close that process or set NESTOR_CHROME_DEBUG_PORT to a free port.`,
    );
  }

  if (
    await isDebuggerEndpointOwnedByUserDataDir(preferredDebugPort, userDataDir)
  ) {
    return preferredDebugPort;
  }

  for (
    let candidatePort = preferredDebugPort + 1;
    candidatePort < preferredDebugPort + 20;
    candidatePort += 1
  ) {
    if (!(await isTcpPortReachable(candidatePort))) {
      return candidatePort;
    }
  }

  throw new Error(
    `Remote debugging port ${preferredDebugPort} is already serving another browser session. Close that browser or set NESTOR_CHROME_DEBUG_PORT to a free port.`,
  );
}

export async function waitForBrowserConnection<T>(
  connect: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return connect();
  signal.throwIfAborted();
  let onAbort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Stopped while attaching to Chrome."),
      );
  });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([connect(), stopped]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Recheck endpoint liveness before each reconnect; Stop interrupts backoff. */
export async function attachToLiveDebugger<T>(input: {
  attach(): Promise<T>;
  endpointReady(): Promise<boolean>;
  signal: AbortSignal;
}): Promise<T> {
  return waitForBrowserConnection(async () => {
    let delayMs = 250;
    for (;;) {
      input.signal.throwIfAborted();
      try {
        return await input.attach();
      } catch (cause) {
        input.signal.throwIfAborted();
        if (!(await input.endpointReady()))
          throw new Error(
            "Chrome's debugging endpoint disappeared while attaching.",
            { cause },
          );
        await waitForConnection(delayMs, undefined, { signal: input.signal });
        delayMs = Math.min(4_000, delayMs * 2);
      }
    }
  }, input.signal);
}

export async function waitForDebuggerEndpoint(
  debugPort: number,
  chromeProcess?: ChildProcess | null,
  timeoutMs = 20_000,
): Promise<void> {
  const startedAt = Date.now();
  let windowsLauncherExitedAt: number | null = null;

  while (Date.now() - startedAt < timeoutMs) {
    if (await isDebuggerEndpointReady(debugPort)) {
      return;
    }

    if (
      chromeProcess &&
      chromeProcess.exitCode !== null &&
      process.platform !== "win32"
    ) {
      throw new Error(
        `Chrome exited before the remote debugging endpoint on port ${debugPort} became ready.`,
      );
    }

    if (chromeProcess?.exitCode !== null && process.platform === "win32") {
      windowsLauncherExitedAt ??= Date.now();
      if (Date.now() - windowsLauncherExitedAt >= 5_000) {
        throw new Error(
          `Chrome exited before the remote debugging endpoint on port ${debugPort} became ready.`,
        );
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Chrome started but the remote debugging endpoint on port ${debugPort} did not become ready within ${timeoutMs}ms.`,
  );
}
