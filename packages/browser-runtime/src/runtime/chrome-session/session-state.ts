import type { Browser } from "playwright";
import {
  BrowserSessionStateSchema,
  type BrowserSessionState,
  type JobSource,
} from "@nestor/contracts";
import type { RuntimeState } from "../playwright-runtime-state";

export function setSessionState(
  runtime: RuntimeState,
  source: JobSource,
  status: BrowserSessionState["status"],
  label: string,
  detail: string | null,
) {
  runtime.currentSessionState = BrowserSessionStateSchema.parse({
    source,
    status,
    driver: runtime.options.browserHost
      ? "embedded_browser_agent"
      : "chrome_profile_agent",
    label,
    detail,
    lastCheckedAt: new Date().toISOString(),
  });

  return runtime.currentSessionState;
}

export function resetBrowserConnection(runtime: RuntimeState): void {
  runtime.preparedApplicationPages.clear();
  runtime.browserPromise = null;
  runtime.launchedChromeProcess = null;
  runtime.ownsChromeProcess = false;
  setSessionState(
    runtime,
    "target_site",
    "unknown",
    "Browser profile not started",
    "Open the dedicated browser profile when you want the agent to reuse a warm or authenticated browser context.",
  );
}

export function attachBrowserLifecycle(
  runtime: RuntimeState,
  browser: Browser,
): Browser {
  browser.once("disconnected", () => {
    resetBrowserConnection(runtime);
  });

  return browser;
}
