import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ActivityState } from "./activity-state";
import { pageHost } from "./owned-tabs";
import { attachParkedTab } from "./attention";

/** Pages opened for one task: reading a listing, searching a site. */
export function createTaskMethods(
  activity: ActivityState,
): Partial<
  Pick<
    BrowserSessionRuntime,
    | "withTaskPage"
    | "readRenderedPage"
    | "runAgentDiscovery"
    | "captureVisualSnapshot"
  >
> {
  return {
    ...(activity.runtime.withTaskPage
      ? ({
          withTaskPage: (options, run) =>
            activity.browser.runAutomation(
              options.label,
              options.signal,
              (signal, updateActivity, claimPage, claimedTabs) =>
                activity.runtime.withTaskPage!(
                  {
                    ...options,
                    signal,
                    host: {
                      ...pageHost(
                        activity,
                        claimPage,
                        claimedTabs,
                        options.onTab,
                      ),
                      onWaitingForBrowserTab: () =>
                        updateActivity(
                          "Browser tab limit reached · Waiting for a free tab",
                        ),
                      parkPage: async (page) => {
                        // A popup or an auxiliary tab may be the last claim.
                        // Ask the bridge for this Page's exact native identity.
                        const tabId =
                          await activity.browser.identifyAutomationPage(page);
                        if (!tabId || !(await claimedTabs()).includes(tabId))
                          return null;
                        signal.throwIfAborted();
                        if (page.isClosed()) return null;
                        activity.browser.parkTab(tabId, {
                          kind: "user_action",
                          title: options.label,
                          detail: "Review or continue in this tab.",
                        });
                        return tabId;
                      },
                    },
                  },
                  run,
                ),
              { cleanupOnFinish: true },
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(activity.runtime.readRenderedPage
      ? {
          readRenderedPage: (url, options) =>
            activity.browser.runAutomation(
              "Reading job listing",
              undefined,
              (signal, _update, claimPage, claimedTabs) =>
                activity.runtime.readRenderedPage!(url, {
                  ...options,
                  signal: options?.signal
                    ? AbortSignal.any([signal, options.signal])
                    : signal,
                  onPage: async (page) => {
                    claimPage(page);
                    await claimedTabs();
                    await options?.onPage?.(page);
                  },
                }),
              // The reader closes the main page. Its popups belong to the
              // same operation, including when navigation throws.
              { cleanupOnFinish: true },
            ),
        }
      : {}),
    ...(activity.runtime.runAgentDiscovery
      ? ({
          runAgentDiscovery: (source, options) =>
            activity.browser.runAutomation(
              `Browsing ${options.siteLabel}`.slice(0, 200),
              options.signal,
              (signal, _updateActivity, claimPage, claimedTabs) => {
                const currentTabs = activity.browser.getState().tabs;
                const protectedPages = (options.protectedPages ?? []).map(
                  (protectedPage) => {
                    const currentTab = protectedPage.tabId
                      ? currentTabs.find(
                          (candidate) => candidate.id === protectedPage.tabId,
                        )
                      : null;
                    return currentTab
                      ? {
                          ...protectedPage,
                          url: currentTab.url,
                          title: currentTab.title,
                        }
                      : protectedPage;
                  },
                );
                return activity.runtime.runAgentDiscovery!(source, {
                  ...options,
                  ...pageHost(activity, claimPage, claimedTabs),
                  protectedPages,
                  signal,
                  onWaitingForBrowserTab: () => {
                    _updateActivity(
                      "Browser tab limit reached · Waiting for a free tab",
                    );
                    options.onWaitingForBrowserTab?.();
                  },
                }).then(async (result) =>
                  attachParkedTab(
                    activity,
                    result,
                    result.agentMetadata?.parkedTab ? await claimedTabs() : [],
                    options.siteLabel ?? result.querySummary,
                  ),
                );
              },
              {
                cleanupOnFinish: true,
                ...(options.searchRequest?.sourceIds?.length === 1 &&
                options.dedicatedPage
                  ? {
                      discoverySite: {
                        id: Number(options.searchRequest.sourceIds[0]),
                        label: options.siteLabel,
                      },
                    }
                  : {}),
              },
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(activity.runtime.captureVisualSnapshot
      ? ({
          captureVisualSnapshot: (source, request) =>
            activity.browser.runAutomation(
              "Reading browser page",
              undefined,
              () => activity.runtime.captureVisualSnapshot!(source, request),
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
  };
}
