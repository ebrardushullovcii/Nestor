import type { BrowserState } from "../embedded-browser-state";
import { isWaitingTab } from "../tab-management/tab-sleep";
import {
  FRESH_PREPARED_WINDOW_MS,
  canDiscardPreparedForm,
} from "../application-forms/waiting-forms";
import { MEMORY_CLEANUP_INTERVAL_MS, type CleanupPass } from "./choose-form";

const DEFERRED_FRESH_RECLAIM_MS = 300;

/** Close one waiting form. Answers how soon to try again when a fresh one stays open. */
export async function closeWaitingForm(
  state: BrowserState,
  owner: string,
  tabs: Set<string>,
): Promise<number | null> {
  const label = [...tabs]
    .map((id) => state.applicationTabLabels.get(id))
    .find((value) => value !== undefined);
  const discarded = await state.reclaimPreparedForm!(
    owner,
    () =>
      state.ownedTabs.get(owner) === tabs &&
      canDiscardPreparedForm(state, owner),
  ).catch(() => false);
  if (discarded) {
    state.reclaimedTabs.add(tabs);
    const currentTabs = state.ownedTabs.get(owner);
    if (label && (!currentTabs || currentTabs === tabs))
      state.discardedFormLabels.set(owner, label);
  } else if (state.ownedTabs.get(owner) === tabs) {
    const markedAt = state.preparedFormMarkedAt.get(owner) ?? 0;
    const isFresh = Date.now() - markedAt < FRESH_PREPARED_WINDOW_MS;
    const deferralMs = isFresh
      ? DEFERRED_FRESH_RECLAIM_MS
      : MEMORY_CLEANUP_INTERVAL_MS;
    state.deferredReclaims.set(tabs, Date.now() + deferralMs);
    if (isFresh) return deferralMs + 25;
  }
  return null;
}

/** Collect unreachable objects of the hidden pages; the pages keep their answers. */
export async function collectHiddenGarbage(pass: CleanupPass): Promise<void> {
  const { state } = pass;
  const hidden = pass.memory.tabs.filter(
    (tab) =>
      tab.tabId !== state.activeTabId || state.presentation === "minimized",
  );
  await Promise.all(
    hidden.map(async ({ tabId }) => {
      const page = state.pageMap.get(tabId);
      if (!page || page.contents.isDestroyed() || !isWaitingTab(state, tabId))
        return;
      // Only unreachable objects are collected. The live DOM, selected files,
      // session and form answers remain in the same tab.
      if (page.contents.debugger.isAttached()) {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          page.contents.debugger
            .sendCommand("HeapProfiler.collectGarbage")
            .catch(() => undefined),
          new Promise<void>((resolve) => {
            deadline = setTimeout(resolve, 2_000);
            deadline.unref?.();
          }),
        ]).finally(() => clearTimeout(deadline));
      }
    }),
  );
}
