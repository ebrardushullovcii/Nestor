import {
  BrowserSessionStateSchema,
  type BrowserVisualSnapshotRequest,
} from "@nestor/contracts";
import type { BrowserSessionRuntime } from "../../shared/runtime-types";
import {
  createInconclusiveSourceAccessProbeResult,
  inspectSourceAccessPage,
  selectUniqueSourceAccessPage,
} from "../../page/source-access-probe";
import {
  type RuntimeState,
  pagesInUseByOtherRuns,
  getLivePreparedApplicationPages,
} from "../playwright-runtime-state";
import { persistBrowserWindowBounds } from "./window-bounds";
import { setSessionState, resetBrowserConnection } from "./session-state";
import {
  waitForChromeProcessExit,
  terminateChromeProcess,
} from "./chrome-process";
import {
  openSessionAtTarget,
  captureVisualSnapshotForSource,
} from "../application-pages/ready-page";

/** Opening, closing and describing the browser session. */
export function createSessionMethods(
  runtime: RuntimeState,
): Pick<
  BrowserSessionRuntime,
  | "getSessionState"
  | "openSession"
  | "closeSession"
  | "inspectSourceAccess"
  | "captureVisualSnapshot"
> {
  return {
    getSessionState(source) {
      return Promise.resolve(
        BrowserSessionStateSchema.parse({
          ...runtime.currentSessionState,
          source,
        }),
      );
    },
    async openSession(source, options) {
      return openSessionAtTarget(runtime, {
        source,
        targetUrl: options?.targetUrl ?? null,
        ...(options?.reuseExistingPage !== undefined
          ? { reuseExistingPage: options.reuseExistingPage }
          : {}),
      });
    },
    async closeSession(source) {
      runtime.connectionController?.abort();
      if (
        pagesInUseByOtherRuns(runtime).length > 0 ||
        getLivePreparedApplicationPages(runtime).length > 0
      ) {
        return BrowserSessionStateSchema.parse({
          ...runtime.currentSessionState,
          source,
        });
      }
      if (runtime.options.browserHost) {
        await runtime.options.browserHost.close();
        resetBrowserConnection(runtime);
        return setSessionState(
          runtime,
          source,
          "unknown",
          "Browser closed",
          "Browser pages are closed. Saved sign-ins are kept.",
        );
      }
      const chromeProcess = runtime.launchedChromeProcess;
      const shouldTerminateChromeProcess = runtime.ownsChromeProcess;
      runtime.launchedChromeProcess = null;
      runtime.ownsChromeProcess = false;

      try {
        if (runtime.browserPromise) {
          const browser = await runtime.browserPromise;
          if (shouldTerminateChromeProcess) {
            await persistBrowserWindowBounds(runtime, browser).catch(
              () => undefined,
            );
            const browserClosedGracefully = await browser.close().then(
              () => true,
              () => false,
            );
            if (browserClosedGracefully && chromeProcess) {
              await waitForChromeProcessExit(runtime, chromeProcess, 5_000);
            }
          }
        }
      } catch {
        // Ignore browser close failures and continue process cleanup.
      } finally {
        await terminateChromeProcess(
          runtime,
          chromeProcess,
          shouldTerminateChromeProcess,
        ).catch(() => {});
        resetBrowserConnection(runtime);
      }

      return setSessionState(
        runtime,
        source,
        "unknown",
        "Browser profile closed",
        "The dedicated browser profile is closed. It will reopen automatically when the next run starts.",
      );
    },
    async inspectSourceAccess(source, input) {
      void source;
      if (runtime.options.browserHost) {
        const openBrowser = await runtime.options.browserHost.getOpenBrowser();
        if (!openBrowser)
          return createInconclusiveSourceAccessProbeResult(input);
        runtime.browserPromise = Promise.resolve(openBrowser);
      }
      if (!runtime.browserPromise) {
        return createInconclusiveSourceAccessProbeResult(input);
      }

      const browser = await runtime.browserPromise.catch(() => null);
      if (!browser || !browser.isConnected()) {
        return createInconclusiveSourceAccessProbeResult(input);
      }

      const pages = browser.contexts().flatMap((context) => context.pages());
      const page = selectUniqueSourceAccessPage(pages, input.expectedOrigin);
      return page
        ? inspectSourceAccessPage(page, input)
        : createInconclusiveSourceAccessProbeResult(input);
    },
    async captureVisualSnapshot(source, request: BrowserVisualSnapshotRequest) {
      return captureVisualSnapshotForSource(runtime, source, request);
    },
  };
}
