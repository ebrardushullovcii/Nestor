import { spawn, type ChildProcess } from "node:child_process";
import type { RuntimeState } from "../playwright-runtime-state";

export async function waitForChromeProcessExit(
  runtime: RuntimeState,
  chromeProcess: ChildProcess,
  timeoutMs: number,
): Promise<boolean> {
  if (chromeProcess.exitCode !== null) {
    return true;
  }

  return new Promise<boolean>((resolve) => {
    const onSettled = () => {
      clearTimeout(timeout);
      chromeProcess.off("exit", onExit);
      chromeProcess.off("error", onError);
    };
    const onExit = () => {
      onSettled();
      resolve(true);
    };
    const onError = () => {
      onSettled();
      resolve(true);
    };
    const timeout = setTimeout(() => {
      onSettled();
      resolve(false);
    }, timeoutMs);

    chromeProcess.once("exit", onExit);
    chromeProcess.once("error", onError);
  });
}

export async function terminateChromeProcess(
  runtime: RuntimeState,
  chromeProcess: ChildProcess | null,
  shouldTerminate: boolean,
): Promise<void> {
  if (
    !shouldTerminate ||
    !chromeProcess?.pid ||
    chromeProcess.exitCode !== null
  ) {
    return;
  }

  try {
    if (process.platform === "win32") {
      const taskkill = spawn(
        "taskkill",
        ["/PID", String(chromeProcess.pid), "/T", "/F"],
        {
          stdio: "ignore",
          windowsHide: true,
        },
      );
      await new Promise<void>((resolve) => {
        taskkill.once("exit", () => resolve());
        taskkill.once("error", () => resolve());
      });
      await waitForChromeProcessExit(runtime, chromeProcess, 5_000);
      return;
    }

    process.kill(-chromeProcess.pid, "SIGTERM");
    const exitedAfterSigterm = await waitForChromeProcessExit(
      runtime,
      chromeProcess,
      1_000,
    );

    if (!exitedAfterSigterm) {
      process.kill(-chromeProcess.pid, "SIGKILL");
      await waitForChromeProcessExit(runtime, chromeProcess, 1_000);
    }
  } catch {
    try {
      chromeProcess.kill("SIGTERM");
      const exitedAfterSigterm = await waitForChromeProcessExit(
        runtime,
        chromeProcess,
        1_000,
      );

      if (!exitedAfterSigterm) {
        chromeProcess.kill("SIGKILL");
        await waitForChromeProcessExit(runtime, chromeProcess, 1_000);
      }
    } catch {
      // Ignore cleanup failures here; session reset still clears local state.
    }
  }
}

export async function terminateLaunchedChromeProcess(
  runtime: RuntimeState,
): Promise<void> {
  const chromeProcess = runtime.launchedChromeProcess;
  const shouldTerminate = runtime.ownsChromeProcess;
  runtime.launchedChromeProcess = null;
  runtime.ownsChromeProcess = false;

  await terminateChromeProcess(runtime, chromeProcess, shouldTerminate);
}
