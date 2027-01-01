import { waitingFormsOverBudget } from "../application-forms/waiting-form-memory";
import type { WaitingFormMemory } from "@nestor/contracts";
import type { BrowserState } from "../embedded-browser-state";
import { MAX_TOTAL_TABS, openTabCount } from "../tab-management/tab-counts";
import {
  FRESH_PREPARED_WINDOW_MS,
  activeWaitingHeadroom,
  canDiscardPreparedForm,
  isReclaimDeferred,
  liveWaitingForms,
  waitingFormsBeyond,
} from "../application-forms/waiting-forms";

export const MEMORY_CLEANUP_INTERVAL_MS = 10_000;

/** One cleanup, with the memory it read last. */
export interface CleanupPass {
  state: BrowserState;
  memory: WaitingFormMemory;
}

function liveFormLimit({ state }: CleanupPass): number {
  return state.memoryCleanupDeferExcess && state.operations.size > 0
    ? state.liveWaitingLimit + activeWaitingHeadroom(state)
    : state.liveWaitingLimit;
}

// Live pages past the most recent `liveWaitingLimit`: the ones to close.
// During active automation, allow a small burst buffer before reclaiming
// overflow so short waves stay contention-free without unbounded tab growth.
// A page that could not close never makes a more recent one close.
function formsBeyondLimit(pass: CleanupPass): Set<string> {
  const { state } = pass;
  const effectiveLimit = liveFormLimit(pass);
  return new Set(
    [...waitingFormsBeyond(state, effectiveLimit)].filter(
      (owner) =>
        // A held page alone is no reason to collect every hidden
        // renderer's heap after each operation.
        canDiscardPreparedForm(state, owner) &&
        !isReclaimDeferred(state, owner),
    ),
  );
}

function hasMemoryPressure({ state, memory }: CleanupPass): boolean {
  return (
    waitingFormsOverBudget(memory) || openTabCount(state) >= MAX_TOTAL_TABS - 2
  );
}

export function needsReclaim(pass: CleanupPass): boolean {
  return formsBeyondLimit(pass).size > 0 || hasMemoryPressure(pass);
}

export function nextFormToClose(pass: CleanupPass): string | null {
  const { state } = pass;
  if (!state.reclaimPreparedForm) return null;
  const pressure = hasMemoryPressure(pass);
  const excess = formsBeyondLimit(pass);
  if (!pressure && excess.size === 0) return null;
  const candidates = liveWaitingForms(state)
    .filter(
      (owner) =>
        (pressure || excess.has(owner)) &&
        canDiscardPreparedForm(state, owner) &&
        !isReclaimDeferred(state, owner),
    )
    .sort((a, b) => {
      // Question-only forms close directly without opening a duplicate
      // verification renderer; drain them first to drop memory immediately.
      const aQuestionOnly = state.questionOnlyForms.has(a) ? 0 : 1;
      const bQuestionOnly = state.questionOnlyForms.has(b) ? 0 : 1;
      if (aQuestionOnly !== bQuestionOnly) return aQuestionOnly - bQuestionOnly;
      return (
        (state.preparedForms.get(a) ?? 0) - (state.preparedForms.get(b) ?? 0)
      );
    });
  return candidates[0] ?? null;
}

export function soonestRetryMs(pass: CleanupPass): number | null {
  const { state } = pass;
  if (!state.reclaimPreparedForm) return null;
  const effectiveLimit = liveFormLimit(pass);
  const pressure = hasMemoryPressure(pass);
  const ordered = liveWaitingForms(state).sort(
    (a, b) =>
      (state.preparedForms.get(b) ?? 0) - (state.preparedForms.get(a) ?? 0),
  );
  const excess = waitingFormsBeyond(state, effectiveLimit);
  const now = Date.now();
  let soonest: number | null = null;
  for (const owner of ordered) {
    if (!pressure && !excess.has(owner)) continue;
    if (!canDiscardPreparedForm(state, owner)) continue;
    const markedAt = state.preparedFormMarkedAt.get(owner) ?? 0;
    if (now - markedAt >= FRESH_PREPARED_WINDOW_MS) continue;
    const tabs = state.ownedTabs.get(owner);
    const retryAfter = tabs && state.deferredReclaims.get(tabs);
    if (retryAfter !== undefined && now <= retryAfter) {
      const delay = Math.max(1, retryAfter - now + 25);
      soonest = soonest === null ? delay : Math.min(soonest, delay);
    }
  }
  return soonest;
}

export function shouldStartPass(pass: CleanupPass): boolean {
  const { state } = pass;
  if (state.closing) return false;
  if (!needsReclaim(pass)) return false;
  if (formsBeyondLimit(pass).size > 0 || nextFormToClose(pass) !== null)
    return true;
  return Date.now() - state.lastMemoryCleanupAt > MEMORY_CLEANUP_INTERVAL_MS;
}
