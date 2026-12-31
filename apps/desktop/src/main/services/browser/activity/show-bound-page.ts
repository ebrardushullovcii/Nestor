import type { ActivityState } from "./activity-state";

export function showBoundPage(activity: ActivityState, key: string): boolean {
  const tabs = activity.browser.getApplicationTabIds(key);
  // A live sign-in popup belongs to the same binding. A detached
  // Playwright page must not cause Open to release the whole draft.
  return tabs.length > 1
    ? activity.browser.focusRetainedApplicationPage(key)
    : tabs.length === 1 && activity.browser.showTab(tabs[0]!);
}
