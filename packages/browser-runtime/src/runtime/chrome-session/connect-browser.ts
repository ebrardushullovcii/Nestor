import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import type { Browser, BrowserContext } from "playwright";
import type { RuntimeState } from "../playwright-runtime-state";
import {
  markManagedChromeProfileExitedCleanly,
  resolveChromeExecutable,
} from "./chrome-profile";
import {
  getDebuggerWebSocketUrl,
  isDebuggerEndpointReady,
  resolveBrowserDebugPort,
  waitForBrowserConnection,
  attachToLiveDebugger,
  waitForDebuggerEndpoint,
} from "./debug-port";
import { restoreBrowserWindowBounds } from "./window-bounds";
import {
  resetBrowserConnection,
  attachBrowserLifecycle,
} from "./session-state";
import { terminateLaunchedChromeProcess } from "./chrome-process";
import { configureTraceCapture } from "../../page/page-trace/trace-bindings";

async function connectBrowser(
  runtime: RuntimeState,
  signal: AbortSignal,
): Promise<Browser> {
  const { chromium } = await import("playwright");
  const browser = attachBrowserLifecycle(
    runtime,
    await attachToLiveDebugger({
      signal,
      endpointReady: () => isDebuggerEndpointReady(runtime.activeDebugPort),
      attach: async () => {
        const endpoint =
          (await getDebuggerWebSocketUrl(runtime.activeDebugPort)) ??
          `http://127.0.0.1:${runtime.activeDebugPort}`;
        signal.throwIfAborted();
        const connection = await chromium.connectOverCDP(endpoint);
        // Playwright has no signal option. Release a late CDP attachment
        // after Stop; closing this connection disconnects the transport.
        if (signal.aborted) {
          await connection.close();
          signal.throwIfAborted();
        }
        return connection;
      },
    }),
  );
  await restoreBrowserWindowBounds(runtime, browser).catch(() => undefined);
  return browser;
}

async function ensureBrowser(
  runtime: RuntimeState,
  signal?: AbortSignal,
): Promise<Browser> {
  if (runtime.options.browserHost) {
    const pending = runtime.options.browserHost.connect().then(
      (browser) => {
        runtime.activeHostBrowser = browser;
        if (
          !runtime.watchedHostBrowsers.has(browser) &&
          typeof browser.once === "function"
        ) {
          runtime.watchedHostBrowsers.add(browser);
          browser.once("disconnected", () => {
            if (runtime.activeHostBrowser === browser) {
              runtime.activeHostBrowser = null;
              runtime.browserPromise = null;
            }
          });
        }
        return browser;
      },
      (error: unknown) => {
        if (runtime.browserPromise === pending) {
          runtime.browserPromise = null;
        }
        throw error;
      },
    );
    runtime.browserPromise = pending;
    return pending;
  }
  if (runtime.browserPromise) {
    const existing = runtime.browserPromise;
    try {
      const browser = await waitForBrowserConnection(() => existing, signal);

      if (browser.isConnected()) {
        return browser;
      }
    } catch {
      signal?.throwIfAborted();
      resetBrowserConnection(runtime);
    }
  }

  runtime.connectionController = new AbortController();
  const connectionSignal = signal
    ? AbortSignal.any([signal, runtime.connectionController.signal])
    : runtime.connectionController.signal;
  runtime.browserPromise = (async () => {
    connectionSignal.throwIfAborted();
    runtime.activeDebugPort = await resolveBrowserDebugPort(
      runtime.debugPort,
      runtime.options.userDataDir,
    );

    if (!(await isDebuggerEndpointReady(runtime.activeDebugPort))) {
      const chromeExecutable = await resolveChromeExecutable(
        runtime.options.chromeExecutablePath,
      );

      await mkdir(runtime.options.userDataDir, { recursive: true });
      await markManagedChromeProfileExitedCleanly(runtime.options.userDataDir);

      const launchArgs = [
        `--remote-debugging-port=${runtime.activeDebugPort}`,
        `--user-data-dir=${runtime.options.userDataDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-session-crashed-bubble",
        "--hide-crash-restore-bubble",
        // Extension service workers can observe or mutate application pages
        // outside the typed runtime boundary. Keep the managed profile's
        // ordinary cookies/session state, but never activate installed
        // extensions in an automation-owned Chrome process.
        "--disable-extensions",
        // Chrome can still start bundled component-extension background
        // workers when ordinary extensions are disabled. Those workers are
        // unrelated to an ATS page but must not make the fail-closed active
        // worker gate reject every fresh managed profile.
        "--disable-component-extensions-with-background-pages",
        "--new-window",
        "about:blank",
      ];

      if (runtime.options.headless) {
        launchArgs.push("--headless=new");
      }

      runtime.launchedChromeProcess = spawn(chromeExecutable, launchArgs, {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      runtime.ownsChromeProcess = true;
      runtime.launchedChromeProcess.once("exit", () => {
        // Chrome on Windows can hand off from the short-lived process returned
        // by spawn to a continuing browser process. The CDP connection owns the
        // authoritative lifecycle after that handoff.
        if (process.platform !== "win32") {
          resetBrowserConnection(runtime);
        }
      });
      runtime.launchedChromeProcess.unref();

      try {
        await waitForDebuggerEndpoint(
          runtime.activeDebugPort,
          runtime.launchedChromeProcess,
        );
      } catch (error) {
        await terminateLaunchedChromeProcess(runtime).catch(() => undefined);
        throw error;
      }
    }

    return connectBrowser(runtime, connectionSignal);
  })().catch(async (error: unknown) => {
    await terminateLaunchedChromeProcess(runtime).catch(() => undefined);
    resetBrowserConnection(runtime);
    throw error;
  });

  return runtime.browserPromise;
}

export async function getContext(
  runtime: RuntimeState,
  signal?: AbortSignal,
): Promise<BrowserContext> {
  const browser = await ensureBrowser(runtime, signal);
  const context = browser.contexts()[0];

  if (!context) {
    throw new Error(
      "Chrome opened but did not expose a default browsing context for automation.",
    );
  }

  configureTraceCapture(
    context,
    runtime.options.browserHost?.capturePageForTrace,
  );
  return context;
}
