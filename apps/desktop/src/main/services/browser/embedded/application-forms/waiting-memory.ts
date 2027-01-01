import { getWaitingFormMemory } from "../waiting-memory/read-memory";
import {
  MEMORY_CLEANUP_INTERVAL_MS,
  needsReclaim,
  nextFormToClose,
  shouldStartPass,
  soonestRetryMs,
  type CleanupPass,
} from "../waiting-memory/choose-form";
import {
  closeWaitingForm,
  collectHiddenGarbage,
} from "../waiting-memory/close-form";
import type { WaitingFormMemory } from "@nestor/contracts";
import type { BrowserState } from "../embedded-browser-state";
import { scheduleIdleAutomationClose } from "../automation/idle-close";
import { hasTabCapacity } from "../tab-management/tab-counts";

export const MEMORY_SAMPLE_INTERVAL_MS = 1_000;

const MEMORY_CLEANUP_SLICE_MS = 5_000;

const MEMORY_CLEANUP_QUIET_MS = 250;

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

function scheduleDeferredReclaimRetry(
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

function scheduleMemoryCleanupContinuation(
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
  state.memoryCleanupDeferExcess = deferExcessWhileActive;
  const pass: CleanupPass = { state, memory: getWaitingFormMemory(state) };
  state.lastMemorySampleAt = Date.now();
  if (!shouldStartPass(pass)) {
    const retryDelay = soonestRetryMs(pass);
    if (retryDelay !== null) {
      scheduleDeferredReclaimRetry(state, retryDelay, deferExcessWhileActive);
    }
    return pass.memory;
  }
  state.memoryCleanupPending = true;
  state.memoryCleanup = (async () => {
    let firstPass = true;
    while (state.memoryCleanupPending && !state.closing) {
      state.memoryCleanupPending = false;
      if (!firstPass) {
        pass.memory = getWaitingFormMemory(state);
        state.lastMemorySampleAt = Date.now();
        if (!shouldStartPass(pass)) {
          const pendingFreshRetryMs = soonestRetryMs(pass);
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
        const owner = nextFormToClose(pass);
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
        attemptedInSlice += 1;
        const retryMs = await closeWaitingForm(state, owner, tabs);
        if (retryMs !== null)
          freshDeferralRetryMs = Math.min(
            freshDeferralRetryMs ?? Infinity,
            retryMs,
          );
        // Re-sample only after yielding to work that may change the pages.
        pass.memory = getWaitingFormMemory(state);
      }
      if (sliced) {
        // Remaining eligible forms continue on the next turn so
        // time-slicing never strands waiting pages or blocks concurrent callers.
        state.memoryCleanupPending = false;
        if (nextFormToClose(pass) !== null)
          scheduleMemoryCleanupContinuation(
            state,
            state.memoryCleanupDeferExcess,
          );
        else {
          const pendingFreshRetryMs =
            freshDeferralRetryMs ?? soonestRetryMs(pass);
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
      const pendingFreshRetryMs = freshDeferralRetryMs ?? soonestRetryMs(pass);
      if (pendingFreshRetryMs !== null && !state.memoryCleanupPending) {
        scheduleDeferredReclaimRetry(
          state,
          pendingFreshRetryMs,
          state.memoryCleanupDeferExcess,
        );
      }
      if (state.memoryCleanupPending) continue;
      if (state.closing || !needsReclaim(pass)) continue;
      if (Date.now() - state.lastMemoryCleanupAt <= MEMORY_CLEANUP_INTERVAL_MS)
        continue;
      // Unsupported forms keep their exact page; reclaim unreachable objects
      // without retrying an AI preparation or changing their answers.
      state.lastMemoryCleanupAt = Date.now();
      await collectHiddenGarbage(pass);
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
