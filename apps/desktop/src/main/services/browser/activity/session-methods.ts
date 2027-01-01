import {
  type BrowserSessionRuntime,
  type OpenBrowserSessionOptions,
  classifySourceAccess,
  collectVisibleAccessSignals,
  type VisibleAccessSignals,
} from "@nestor/browser-runtime";

import type { ActivityState } from "./activity-state";
import { flagSession, flagAfter } from "./attention";

// The same read the runtime runs through Playwright, run directly in one tab.
const VISIBLE_ACCESS_SIGNALS_SCRIPT = `(${collectVisibleAccessSignals.toString()})()`;

/** Opening and closing the browser, and searching with it. */
export function createSessionMethods(
  activity: ActivityState,
): Pick<
  BrowserSessionRuntime,
  | "getSessionState"
  | "openSession"
  | "closeSession"
  | "closeParkedTab"
  | "runDiscovery"
  | "inspectSourceAccess"
> {
  return {
    async getSessionState(source) {
      const session = await activity.runtime.getSessionState(source);
      const state = activity.browser.getState();
      return state.phase === "closed" || state.phase === "closing"
        ? {
            ...session,
            status: "unknown",
            label: "Browser closed",
            detail:
              "Open the browser to visit a website. Saved sign-ins are kept.",
          }
        : session.status === "unknown"
          ? {
              ...session,
              status: "ready",
              label: "Browser open",
              detail:
                "The browser is available. A website may still require sign-in.",
            }
          : session;
    },
    async openSession(source, options?: OpenBrowserSessionOptions) {
      if (options?.purpose === "automation") {
        return activity.browser.runAutomation(
          "Opening browser",
          undefined,
          () =>
            activity.runtime
              .openSession(source, options)
              .then((...args) => flagSession(activity, ...args)),
        );
      }
      // Opening the shared browser is observation or task-local help, not a
      // request to stop every other discovery or preparation. A tab parked
      // for this step is shown as it is; its address may have moved on since
      // it was parked, and opening that address again would make a second tab.
      const shown = options?.tabId
        ? activity.browser.showTab(options.tabId)
        : false;
      if (!shown && options?.parkedFor && options.targetUrl)
        // The parked tab is gone (a restart, or it was closed): open the
        // address again as that parked tab, bound to the same request.
        activity.browser.reopenParkedTab(
          options.targetUrl,
          options.tabId ?? null,
          options.parkedFor === "sign_in"
            ? {
                kind: "sign_in",
                title: "Sign in to continue",
                detail:
                  "Sign in here; Job Finder carries on with this source by itself once you're in.",
              }
            : {
                kind: "challenge",
                title: "This page needs a human",
                detail:
                  "Finish the step in this tab; Job Finder carries on with this source by itself.",
              },
        );
      else if (!shown)
        await activity.browser.command({
          type: "open",
          ...(options?.targetUrl ? { url: options.targetUrl } : {}),
        });
      // Human sign-in remains usable while agent activity is paused.
      return {
        ...(await activity.runtime.getSessionState(source)),
        status: "ready",
        label: "Browser open",
        detail: "Sign in in the browser, then return to your workflow.",
      };
    },
    closeSession: (source) => activity.runtime.closeSession(source),
    async closeParkedTab(source, tab) {
      if (tab.tabId) {
        activity.browser.closeParkedTab(tab.tabId);
        return;
      }
      await activity.runtime.closeParkedTab?.(source, tab);
    },
    runDiscovery: (source, preferences) =>
      activity.browser.runAutomation("Finding jobs", undefined, () =>
        flagAfter(
          activity,
          source,
          activity.runtime.runDiscovery(source, preferences),
        ),
      ),
    async inspectSourceAccess(source, input) {
      // A parked tab is read in place, and only that tab: another tab on the
      // same site never stands in for it. Without a live parked tab (none
      // was recorded, or a restart closed it), the one tab open on the
      // expected site is read, and only when exactly one is: the person may
      // have signed in in a tab they opened themselves, which automation
      // cannot see.
      const probeTabId = resolveSourceAccessProbeTab(
        activity.browser.getState().tabs,
        input,
      );
      if (probeTabId) {
        const read = await activity.browser
          .readTab<VisibleAccessSignals>(
            probeTabId,
            VISIBLE_ACCESS_SIGNALS_SCRIPT,
          )
          .catch(() => null);
        if (!read)
          return {
            state: "inconclusive" as const,
            checkedAt: new Date().toISOString(),
            currentOrigin: null,
            signals: [],
          };
        return classifySourceAccess({
          currentUrl: read.url,
          input,
          readSignals: () => Promise.resolve(read.value),
        });
      }
      return activity.runtime.inspectSourceAccess
        ? activity.runtime.inspectSourceAccess(source, input)
        : {
            state: "inconclusive" as const,
            checkedAt: new Date().toISOString(),
            currentOrigin: null,
            signals: [],
          };
    },
  };
}

function tabOriginKey(url: string): string | null {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return null;
  }
}

/**
 * The tab a source-access check reads: the parked tab while it is open,
 * otherwise the only open tab on the expected site (none when two share it).
 */
function resolveSourceAccessProbeTab(
  tabs: ReadonlyArray<{ id: string; url: string }>,
  input: { expectedOrigin: string; tabId?: string | null | undefined },
): string | null {
  if (input.tabId && tabs.some((tab) => tab.id === input.tabId))
    return input.tabId;
  const sameSite = tabs.filter(
    (tab) => tabOriginKey(tab.url) === input.expectedOrigin,
  );
  return sameSite.length === 1 ? sameSite[0]!.id : null;
}
