import {
  WAITING_FORM_BUDGET_PER_PAGE,
  measureWaitingFormMemory,
  waitingFormsOverBudget,
} from "../waiting-form-memory";
import { app } from "electron";
import type { WaitingFormMemory } from "@nestor/contracts";
import type { BrowserState } from "./state";
import { scheduleIdleAutomationClose } from "./idle-close";
import { MAX_TOTAL_TABS, openTabCount, hasTabCapacity } from "./tab-counts";
import { isWaitingTab } from "./tab-sleep";
import {
  FRESH_PREPARED_WINDOW_MS,
  activeWaitingHeadroom,
  isReclaimDeferred,
  liveWaitingForms,
  waitingFormsBeyond,
  canDiscardPreparedForm,
} from "./waiting-forms";

const MEMORY_CLEANUP_INTERVAL_MS = 10_000;

export const MEMORY_SAMPLE_INTERVAL_MS = 1_000;

const MEMORY_CLEANUP_SLICE_MS = 5_000;

const MEMORY_CLEANUP_QUIET_MS = 250;

const DEFERRED_FRESH_RECLAIM_MS = 300;

export function clearMemoryCleanupContinuation(state: BrowserState): void {
  if (state.memoryCleanupContinuationTimer !== null) {
    clearTimeout(state.memoryCleanupContinuationTimer);
    state.memoryCleanupContinuationTimer = null;
  }
  if (state.memoryCleanupIdleTimer !== null) {
    clearTimeout(state.memoryCleanupIdleTimer);
    state.memoryCleanupIdleTimer = null;
  }
  if (state.memoryCleanupRetryTimer !== null) {
    clearTimeout(state.memoryCleanupRetryTimer);
    state.memoryCleanupRetryTimer = null;
  }
}

export function scheduleDeferredReclaimRetry(
  state: BrowserState,
  delayMs: number,
  deferExcessWhileActive: boolean,
): void {
  if (state.closing) return;
  if (state.memoryCleanupRetryTimer !== null) return;
  state.memoryCleanupRetryTimer = setTimeout(
    () => {
      state.memoryCleanupRetryTimer = null;
      if (state.closing) return;
      void runReduceWaitingFormMemory(state, true, {
        deferExcessWhileActive,
      }).catch(() => undefined);
    },
    Math.max(1, delayMs),
  );
  state.memoryCleanupRetryTimer.unref();
}

export function scheduleMemoryCleanupContinuation(
  state: BrowserState,
  deferExcessWhileActive: boolean,
): void {
  if (state.closing) return;
  if (state.memoryCleanupContinuationTimer !== null) return;
  state.memoryCleanupContinuationTimer = setTimeout(() => {
    state.memoryCleanupContinuationTimer = null;
    if (state.closing) return;
    void runReduceWaitingFormMemory(state, true, {
      deferExcessWhileActive,
    }).catch(() => undefined);
  }, 0);
  state.memoryCleanupContinuationTimer.unref?.();
}

export function scheduleIdleMemoryCleanup(state: BrowserState): void {
  if (state.closing) return;
  if (state.memoryCleanupIdleTimer !== null) return;
  state.memoryCleanupIdleTimer = setTimeout(() => {
    state.memoryCleanupIdleTimer = null;
    if (state.closing) return;
    void runReduceWaitingFormMemory(state, false, {
      deferExcessWhileActive: true,
    }).catch(() => undefined);
  }, MEMORY_CLEANUP_QUIET_MS);
  state.memoryCleanupIdleTimer.unref();
}

export function hasWaitingFormTabs(state: BrowserState): boolean {
  for (const page of state.pageMap.values()) {
    if (!page.contents.isDestroyed() && isWaitingFormTab(state, page.id))
      return true;
  }
  return false;
}

/**
 * A retained application form has its own reclamation target. Only forms
 * with a verified exact refill can be discarded. A search page parked for
 * the person (a sign-in or a site check) is not a form; counting two such
 * pages (530 and 600 MB on a check page) filled the budget and held every
 * other source of a search at "Waiting for a free tab" (ADR 0051).
 */
export function isWaitingFormTab(state: BrowserState, id: string): boolean {
  return (
    [...state.ownedTabs.values()].some(
      (tabs) => tabs.has(id) && !state.reclaimedTabs.has(tabs),
    ) &&
    ![...state.operationClaims.values()].some((claim) => claim.tabs.has(id))
  );
}

/** Read native process metrics; no page content or answer leaves its renderer. */
export function getWaitingFormMemory(state: BrowserState): WaitingFormMemory {
  const tabs = [...state.pageMap.values()].filter(
    (page) => !page.contents.isDestroyed() && isWaitingFormTab(state, page.id),
  );
  return measureWaitingFormMemory({
    recordedAt: new Date().toISOString(),
    tabs: tabs.map((page) => {
      const subframeProcessIds =
        page.contents.mainFrame?.framesInSubtree
          ?.map((frame) =>
            "osProcessId" in frame && typeof frame.osProcessId === "number"
              ? frame.osProcessId
              : null,
          )
          .filter((pid): pid is number => pid !== null && pid > 0) ?? [];
      return {
        tabId: page.id,
        processId: page.contents.getOSProcessId(),
        ...(subframeProcessIds.length > 0 ? { subframeProcessIds } : {}),
        backgroundThrottled: page.contents.getBackgroundThrottling(),
      };
    }),
    processes: tabs.length ? (app.getAppMetrics?.() ?? []) : [],
    budgetBytes:
      Math.max(1, state.liveWaitingLimit) * WAITING_FORM_BUDGET_PER_PAGE,
  });
}

export async function reduceWaitingFormMemory(
  state: BrowserState,
): Promise<WaitingFormMemory> {
  return runReduceWaitingFormMemory(state, false, {
    deferExcessWhileActive: false,
  });
}

export async function runReduceWaitingFormMemory(
  state: BrowserState,
  _continuation: boolean,
  options?: { deferExcessWhileActive?: boolean },
): Promise<WaitingFormMemory> {
  const deferExcessWhileActive = options?.deferExcessWhileActive ?? false;
  if (state.closing) return getWaitingFormMemory(state);
  if (!deferExcessWhileActive) state.memoryCleanupDeferExcess = false;
  clearMemoryCleanupContinuation(state);
  if (state.memoryCleanup) {
    state.memoryCleanupPending = true;
    await state.memoryCleanup;
    return getWaitingFormMemory(state);
  }
  const deferExcess = () =>
    state.memoryCleanupDeferExcess && state.operations.size > 0;
  state.memoryCleanupDeferExcess = deferExcessWhileActive;
  // Live pages past the most recent `liveWaitingLimit`: the ones to close.
  // During active automation, allow a small burst buffer before reclaiming
  // overflow so short waves stay contention-free without unbounded tab growth.
  // A page that could not close never makes a more recent one close.
  const beyondLimit = () => {
    const effectiveLimit = deferExcess()
      ? state.liveWaitingLimit + activeWaitingHeadroom(state)
      : state.liveWaitingLimit;
    return new Set(
      [...waitingFormsBeyond(state, effectiveLimit)].filter(
        (owner) =>
          // A held page alone is no reason to collect every hidden
          // renderer's heap after each operation.
          canDiscardPreparedForm(state, owner) &&
          !isReclaimDeferred(state, owner),
      ),
    );
  };
  const tooManyForms = () => beyondLimit().size > 0;
  let memory = getWaitingFormMemory(state);
  state.lastMemorySampleAt = Date.now();
  const memoryPressure = () =>
    waitingFormsOverBudget(memory) || openTabCount(state) >= MAX_TOTAL_TABS - 2;
  const needsReclaim = () => tooManyForms() || memoryPressure();
  const nextReclaimCandidate = (): string | null => {
    if (!state.reclaimPreparedForm) return null;
    const pressure = memoryPressure();
    const excess = beyondLimit();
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
        if (aQuestionOnly !== bQuestionOnly)
          return aQuestionOnly - bQuestionOnly;
        return (
          (state.preparedForms.get(a) ?? 0) - (state.preparedForms.get(b) ?? 0)
        );
      });
    return candidates[0] ?? null;
  };
  const soonestFreshDeferralDelayMs = (): number | null => {
    if (!state.reclaimPreparedForm) return null;
    const effectiveLimit = deferExcess()
      ? state.liveWaitingLimit + activeWaitingHeadroom(state)
      : state.liveWaitingLimit;
    const pressure = memoryPressure();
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
  };
  const shouldStartPass = (): boolean => {
    if (state.closing) return false;
    if (!needsReclaim()) return false;
    if (tooManyForms() || nextReclaimCandidate() !== null) return true;
    return Date.now() - state.lastMemoryCleanupAt > MEMORY_CLEANUP_INTERVAL_MS;
  };
  if (!shouldStartPass()) {
    const retryDelay = soonestFreshDeferralDelayMs();
    if (retryDelay !== null) {
      scheduleDeferredReclaimRetry(state, retryDelay, deferExcessWhileActive);
    }
    return memory;
  }
  state.memoryCleanupPending = true;
  state.memoryCleanup = (async () => {
    let firstPass = true;
    while (state.memoryCleanupPending && !state.closing) {
      state.memoryCleanupPending = false;
      if (!firstPass) {
        memory = getWaitingFormMemory(state);
        state.lastMemorySampleAt = Date.now();
        if (!shouldStartPass()) {
          const pendingFreshRetryMs = soonestFreshDeferralDelayMs();
          if (pendingFreshRetryMs !== null) {
            scheduleDeferredReclaimRetry(
              state,
              pendingFreshRetryMs,
              state.memoryCleanupDeferExcess,
            );
          }
          break;
        }
      }
      firstPass = false;
      state.memoryCleanupWaitingForCapacity = false;
      const started = Date.now();
      let attemptedInSlice = 0;
      let sliced = false;
      let freshDeferralRetryMs: number | null = null;
      while (!state.closing) {
        const owner = nextReclaimCandidate();
        if (!owner) break;
        // Exact refill verification needs a temporary working tab. Wait
        // for one rather than treating a full browser as an unsafe form.
        // Question-only forms close directly without opening a duplicate tab.
        if (!state.questionOnlyForms.has(owner) && !hasTabCapacity(state)) {
          state.memoryCleanupWaitingForCapacity = true;
          break;
        }
        if (
          attemptedInSlice > 0 &&
          Date.now() - started > MEMORY_CLEANUP_SLICE_MS
        ) {
          sliced = true;
          break;
        }
        const tabs = state.ownedTabs.get(owner);
        if (!tabs) continue;
        const label = [...tabs]
          .map((id) => state.applicationTabLabels.get(id))
          .find((value) => value !== undefined);
        attemptedInSlice += 1;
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
          if (isFresh) {
            freshDeferralRetryMs =
              freshDeferralRetryMs === null
                ? deferralMs + 25
                : Math.min(freshDeferralRetryMs, deferralMs + 25);
          }
        }
        // Re-sample only after yielding to work that may change the pages.
        memory = getWaitingFormMemory(state);
      }
      if (sliced) {
        // Remaining eligible forms continue on the next turn so
        // time-slicing never strands waiting pages or blocks concurrent callers.
        state.memoryCleanupPending = false;
        if (nextReclaimCandidate() !== null)
          scheduleMemoryCleanupContinuation(
            state,
            state.memoryCleanupDeferExcess,
          );
        else {
          const pendingFreshRetryMs =
            freshDeferralRetryMs ?? soonestFreshDeferralDelayMs();
          if (pendingFreshRetryMs !== null) {
            scheduleDeferredReclaimRetry(
              state,
              pendingFreshRetryMs,
              state.memoryCleanupDeferExcess,
            );
          }
        }
        break;
      }
      const pendingFreshRetryMs =
        freshDeferralRetryMs ?? soonestFreshDeferralDelayMs();
      if (pendingFreshRetryMs !== null && !state.memoryCleanupPending) {
        scheduleDeferredReclaimRetry(
          state,
          pendingFreshRetryMs,
          state.memoryCleanupDeferExcess,
        );
      }
      if (state.memoryCleanupPending) continue;
      if (state.closing || !needsReclaim()) continue;
      if (Date.now() - state.lastMemoryCleanupAt <= MEMORY_CLEANUP_INTERVAL_MS)
        continue;
      // Unsupported forms keep their exact page; reclaim unreachable objects
      // without retrying an AI preparation or changing their answers.
      state.lastMemoryCleanupAt = Date.now();
      const hidden = memory.tabs.filter(
        (tab) =>
          tab.tabId !== state.activeTabId || state.presentation === "minimized",
      );
      await Promise.all(
        hidden.map(async ({ tabId }) => {
          const page = state.pageMap.get(tabId);
          if (
            !page ||
            page.contents.isDestroyed() ||
            !isWaitingTab(state, tabId)
          )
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
  })().finally(() => {
    state.memoryCleanup = null;
    state.memoryCleanupPending = false;
    state.memoryCleanupDeferExcess = false;
    scheduleIdleAutomationClose(state);
  });
  await state.memoryCleanup;
  return getWaitingFormMemory(state);
}
