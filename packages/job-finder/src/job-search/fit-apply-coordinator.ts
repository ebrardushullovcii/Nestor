import {
  isAiProviderRateLimited,
  ModelRequestHttpError,
} from "@nestor/ai-providers";
import { traceEvent } from "@nestor/core/run-trace";
import type { JobStore } from "@nestor/db/job-store";
import { errorMessage } from "./async";
import { hasActiveApplyWork } from "./fit-queue";

const MAX_TIMEOUT_MS = 2_147_483_647;
const BACKGROUND_FIT_INITIAL_BACKOFF_MS = 2_000;
const BACKGROUND_FIT_MAX_BACKOFF_MS = 60_000;
const APPLY_DEFER_RECHECK_MS = 2_000;

export interface AiProviderRateLimit {
  retryAfterMs: number | null;
  message: string;
}

export function getAiProviderRateLimit(
  error: unknown,
): AiProviderRateLimit | null {
  const queue: unknown[] = [error];
  const visited = new Set<unknown>();
  while (queue.length) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    if (isAiProviderRateLimited(current)) {
      let retryAfterMs: number | null = null;
      let message = errorMessage(current);
      const causeQueue: unknown[] = [current];
      const seenCauses = new Set<unknown>();
      while (causeQueue.length) {
        const node = causeQueue.shift();
        if (!node || seenCauses.has(node)) continue;
        seenCauses.add(node);
        if (node instanceof ModelRequestHttpError && node.status === 429) {
          retryAfterMs = node.retryAfterMs;
          message = node.message;
          break;
        }
        if (node instanceof Error && node.cause) causeQueue.push(node.cause);
      }
      return { retryAfterMs, message };
    }
    if (current instanceof AggregateError) {
      queue.push(...(current.errors as readonly unknown[]));
    }
    if (current instanceof Error && current.cause) {
      queue.push(current.cause);
    }
  }
  return null;
}

export function computeBackgroundFitBackoffMs(
  hit: AiProviderRateLimit,
  attempt: number,
): number {
  return hit.retryAfterMs !== null
    ? Math.max(0, hit.retryAfterMs)
    : Math.min(
        BACKGROUND_FIT_MAX_BACKOFF_MS,
        BACKGROUND_FIT_INITIAL_BACKOFF_MS * 2 ** (attempt - 1),
      );
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Aborted", "AbortError"),
      );
    };
    const timer = setTimeout(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.min(Math.max(0, ms), MAX_TIMEOUT_MS),
    );
    timer.unref();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface FitApplyCoordinatorDeps {
  store: JobStore;
  lifetimeSignal: AbortSignal;
  isApplyActive?: () => boolean;
  onApplyActivityChange?: (listener: (active: boolean) => void) => () => void;
  canResume: () => boolean;
  onDeferred: () => void;
  onResume: () => void;
}

/**
 * Coordinates background fit scoring with active Apply waves:
 * - Yields background fit passes while Apply work is active.
 * - Cancels in-progress 429 backoff sleeps promptly if Apply starts mid-sleep.
 * - Automatically resumes deferred fit scoring once the Apply wave drains.
 */
export function createFitApplyCoordinator(deps: FitApplyCoordinatorDeps) {
  const isApplyActive = () =>
    deps.isApplyActive ? deps.isApplyActive() : hasActiveApplyWork(deps.store);

  let deferredForApply = false;
  let deferredContextSync = false;
  let applyRecheckTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeupRateLimitSleep: (() => void) | null = null;

  const clearDefer = () => {
    deferredForApply = false;
    deferredContextSync = false;
    if (applyRecheckTimer) clearTimeout(applyRecheckTimer);
    applyRecheckTimer = null;
  };

  const scheduleRecheck = () => {
    if (deps.lifetimeSignal.aborted || applyRecheckTimer) return;
    applyRecheckTimer = setTimeout(() => {
      applyRecheckTimer = null;
      tryResume();
    }, APPLY_DEFER_RECHECK_MS);
    applyRecheckTimer.unref();
  };

  const defer = (options?: {
    remainingCount?: number;
    needsContextSync?: boolean;
  }) => {
    if (deps.lifetimeSignal.aborted) return;
    if (options?.needsContextSync) deferredContextSync = true;
    const wasDeferred = deferredForApply;
    deferredForApply = true;
    deps.onDeferred();
    scheduleRecheck();
    if (!wasDeferred) {
      traceEvent("fit_yielded_to_apply", {
        remainingCount:
          options?.remainingCount ??
          deps.store.unscoredJobIds(Number.MAX_SAFE_INTEGER).length,
      });
    }
  };

  const tryResume = () => {
    if (deps.lifetimeSignal.aborted) {
      clearDefer();
      return;
    }
    if (!deferredForApply || !deps.canResume()) return;
    if (isApplyActive()) {
      scheduleRecheck();
      return;
    }
    const needsContextSync = deferredContextSync;
    clearDefer();
    const remainingCount = deps.store.unscoredJobIds(
      Number.MAX_SAFE_INTEGER,
    ).length;
    if (!needsContextSync && remainingCount === 0) return;
    traceEvent("fit_resumed_after_apply", { remainingCount });
    deps.onResume();
  };

  const noteApplyBusy = () => {
    wakeupRateLimitSleep?.();
  };

  const unsubscribeApplyActivity = deps.onApplyActivityChange?.((busy) => {
    if (deps.lifetimeSignal.aborted) return;
    if (busy) noteApplyBusy();
    else tryResume();
  });

  return {
    get deferred() {
      return deferredForApply;
    },
    isApplyActive,
    defer,
    clearDefer,
    clearContextSync() {
      deferredContextSync = false;
    },
    tryResume,
    noteApplyBusy,
    async waitRateLimitBackoff(
      delayMs: number,
      signal: AbortSignal,
    ): Promise<"completed" | "yielded"> {
      const sleepController = new AbortController();
      const abortSleep = () => sleepController.abort();
      signal.addEventListener("abort", abortSleep, { once: true });
      wakeupRateLimitSleep = abortSleep;
      try {
        await sleepAbortable(delayMs, sleepController.signal);
        return isApplyActive() ? "yielded" : "completed";
      } catch (sleepError) {
        if (signal.aborted) throw sleepError;
        return "yielded";
      } finally {
        if (wakeupRateLimitSleep === abortSleep) wakeupRateLimitSleep = null;
        signal.removeEventListener("abort", abortSleep);
      }
    },
    dispose() {
      clearDefer();
      noteApplyBusy();
      unsubscribeApplyActivity?.();
    },
  };
}
