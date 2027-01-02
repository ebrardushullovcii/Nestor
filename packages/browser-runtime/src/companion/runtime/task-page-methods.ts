import { whileActive } from "../while-active";
import { assertPinned, openTaskTab } from "../open-task-tab";
import { offlineDetail } from "./pinned-browser";
import type { CompanionBrowserRuntime } from "./companion-options";
import type { CompanionState } from "./companion-state";
import { ensurePinnedConnected } from "./session-methods";

/** A tab of the person's browser opened for one task and closed after it. */
export function createTaskPageMethods(
  runtime: CompanionState,
): Pick<CompanionBrowserRuntime, "withTaskPage"> {
  const { transport } = runtime;
  return {
    async withTaskPage({ url, label, signal }, run) {
      signal.throwIfAborted();
      const pin = await ensurePinnedConnected(runtime, { signal });
      signal.throwIfAborted();
      const browserId = pin.pinnedBrowserId;
      if (!browserId || !pin.connected) throw new Error(offlineDetail(pin));
      const controller = new AbortController();
      const page = await openTaskTab(transport, {
        browserId,
        url,
        signal,
        controller,
      });
      const taskSignal = AbortSignal.any([controller.signal, signal]);
      try {
        await page.active.setFocusEmulated(true);
        await transport
          .setPageStatus(browserId, page.active.id, { state: "running", label })
          .catch(() => undefined);
        const { value } = await whileActive(taskSignal, async () => {
          await page.active.quiet();
          return run(page.session, taskSignal);
        });
        assertPinned(transport, browserId);
        return { value, tabId: null };
      } finally {
        controller.abort();
        await page.dispose(true).catch(() => undefined);
      }
    },
  };
}
