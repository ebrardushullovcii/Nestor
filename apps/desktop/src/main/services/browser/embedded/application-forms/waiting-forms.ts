import type { BrowserState } from "../embedded-browser-state";

/** Short retry for a freshly prepared form whose SQLite commit may still be in flight. */
export const FRESH_PREPARED_WINDOW_MS = 5_000;

/** Short-burst waiting headroom while active automation runs before reclaiming oldest forms. */
const ACTIVE_WAITING_EXCESS_HEADROOM = 2;

export function activeWaitingHeadroom(state: BrowserState): number {
  return Math.min(ACTIVE_WAITING_EXCESS_HEADROOM, state.liveWaitingLimit);
}

export function nextPreparedFormOrder(state: BrowserState): number {
  state.preparedFormOrder += 1;
  return state.preparedFormOrder;
}

export function isReclaimDeferred(state: BrowserState, owner: string): boolean {
  const tabs = state.ownedTabs.get(owner);
  const retryAfter = tabs && state.deferredReclaims.get(tabs);
  return retryAfter !== undefined && Date.now() <= retryAfter;
}

export function liveWaitingForms(state: BrowserState): string[] {
  return [...state.preparedForms.keys()].filter((owner) => {
    const tabs = state.ownedTabs.get(owner);
    return Boolean(tabs?.size) && !state.reclaimedTabs.has(tabs!);
  });
}

/**
 * Live waiting forms past the kept-open count. The most recent `limit`
 * forms that still wait on the page stay; a page that could not close still
 * holds its slot, so it never makes a more recent one close. Question-only
 * forms never hold a slot.
 */
export function waitingFormsBeyond(
  state: BrowserState,
  limit: number,
): Set<string> {
  const live = liveWaitingForms(state).sort(
    (a, b) =>
      (state.preparedForms.get(b) ?? 0) - (state.preparedForms.get(a) ?? 0),
  );
  const kept = new Set(
    live
      .filter((owner) => !state.questionOnlyForms.has(owner))
      .slice(0, Math.max(0, limit)),
  );
  return new Set(live.filter((owner) => !kept.has(owner)));
}

export function canDiscardPreparedForm(
  state: BrowserState,
  owner: string,
): boolean {
  const tabs = state.ownedTabs.get(owner);
  if (!tabs?.size) return false;
  const liveTabs = [...tabs].filter((id) => {
    const page = state.pageMap.get(id);
    return Boolean(page && !page.contents.isDestroyed());
  });
  return (
    // The runtime can restore one page. Leaving a popup behind would
    // make Open mistake that popup for the discarded application.
    liveTabs.length === 1 &&
    liveTabs.every(
      (id) =>
        !state.heldTabs.has(id) &&
        !state.parkedTabs.has(id) &&
        !state.personTabs.has(id) &&
        !state.personInputTabs.has(id) &&
        // A Send the person pressed keeps the page until its outcome is
        // read, even after the page moved on and lost its own record.
        !state.personSendPressedAt.has(id) &&
        !state.lentTabs.has(id) &&
        !(
          state.activeTabId === id &&
          state.presentation !== "minimized" &&
          state.viewport?.visible
        ) &&
        ![...state.operationClaims.values()].some((claim) =>
          claim.tabs.has(id),
        ),
    )
  );
}
