import type { DualHostBrowserRuntime } from "./dual-host-options";
import { type HostRouter, pinAccess } from "./host-router";

/** Opening and closing both browsers. */
export function createSessionMethods(
  router: HostRouter,
): Pick<
  DualHostBrowserRuntime,
  | "getSessionState"
  | "openSession"
  | "runDiscovery"
  | "close"
  | "closeSession"
  | "closeParkedTab"
> {
  return {
    getSessionState: (source) => router.builtIn.getSessionState(source),
    async openSession(source, options) {
      const preference = router.getPreference();
      if (
        options?.targetUrl &&
        preference.mode === "always_external" &&
        preference.pinnedBrowserId
      ) {
        const access = pinAccess(router, preference);
        if (!(await access.ensureOnline()))
          throw new Error(access.unavailable());
        return router.companion.openSession(source, options);
      }
      return router.builtIn.openSession(source, options);
    },
    runDiscovery: (source, preferences) =>
      router.builtIn.runDiscovery(source, preferences),
    async close() {
      router.off?.();
      await Promise.all([router.builtIn.close?.(), router.companion.close?.()]);
      router.bindingHost.clear();
    },
    async closeSession(source) {
      const [state] = await Promise.all([
        router.builtIn.closeSession(source),
        router.companion.closeSession(source),
      ]);
      // A source session can close while either host still owns a waiting form.
      return state;
    },
    async closeParkedTab(source, tab) {
      if (tab.tabId && router.companion.discoveryTabs?.has(tab.tabId))
        return router.companion.discoveryTabs.release(tab.tabId);
      await router.builtIn.closeParkedTab?.(source, tab);
    },
  };
}
