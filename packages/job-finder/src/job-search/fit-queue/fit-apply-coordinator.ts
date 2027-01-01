import {
  isAiProviderRateLimited,
  ModelRequestHttpError,
} from "@nestor/ai-providers";
import { traceEvent } from "@nestor/core/run-trace";
import type { JobStore } from "@nestor/db/job-store";
import { errorMessage } from "../discovery/search-concurrency";
import { hasActiveApplyWork } from "../fit-queue";

const MAX_TIMEOUT_MS = 2_147_483_647;
const BACKGROUND_FIT_INITIAL_BACKOFF_MS = 2_000;
const BACKGROUND_FIT_MAX_BACKOFF_MS = 60_000;
const APPLY_DEFER_RECHECK_MS = 2_000;
const DEFAULT_RESUME_DELAY_MS = 300;

interface AiProviderRateLimit {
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

function computeBackgroundFitBackoffMs(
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

interface FitApplyCoordinatorDeps {
  store: JobStore;
  lifetimeSignal: AbortSignal;
  isApplyActive?: () => boolean;
  onApplyActivityChange?: (listener: (active: boolean) => void) => () => void;
  canResume: () => boolean;
  onDeferred: () => void;
  onResume: (delayMs: number) => void;
}

/**
 * Coordinates background fit scoring with active Apply waves and provider 429
 * cooldowns:
 * - Yields background fit passes (including transport retry waits) while Apply
 *   work is active.
 * - Preserves provider Retry-After deadlines and throttle state across short
 *   Apply waves so resuming never beats the provider's cooldown.
 * - Automatically resumes deferred fit scoring once the Apply wave drains.
 */
export function createFitApplyCoordinator(deps: FitApplyCoordinatorDeps) {
  const isApplyActive = () =>
    deps.isApplyActive ? deps.isApplyActive() : hasActiveApplyWork(deps.store);

  let deferredForApply = false;
  let deferredContextSync = false;
  let applyRecheckTimer: ReturnType<typeof setTimeout> | null = null;
  const sleep: BackoffSleep = { wake: null };
  let rateLimitAttempts = 0;
  let rateLimitRetryAt = 0;
  const yieldWaiters = new Set<() => void>();

  const remainingRateLimitDelayMs = () =>
    Math.max(0, rateLimitRetryAt - Date.now());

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
    retryAt?: number;
    rateLimited?: boolean;
    nextAttempt?: number;
  }) => {
    if (deps.lifetimeSignal.aborted) return;
    if (options?.needsContextSync) deferredContextSync = true;
    if (options?.retryAt && options.retryAt > rateLimitRetryAt) {
      rateLimitRetryAt = options.retryAt;
    }
    if (
      options?.nextAttempt !== undefined &&
      options.nextAttempt > rateLimitAttempts
    ) {
      rateLimitAttempts = options.nextAttempt;
    }
    if (options?.rateLimited) {
      rateLimitAttempts = Math.max(1, rateLimitAttempts);
    }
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
    const delayMs = Math.max(
      DEFAULT_RESUME_DELAY_MS,
      remainingRateLimitDelayMs(),
    );
    traceEvent("fit_resumed_after_apply", {
      remainingCount,
      ...(delayMs > DEFAULT_RESUME_DELAY_MS
        ? { cooldownDelayMs: delayMs }
        : {}),
    });
    deps.onResume(delayMs);
  };

  const { noteApplyBusy, unsubscribeApplyActivity } = observeApplyActivity(
    deps,
    sleep,
    yieldWaiters,
    tryResume,
  );

  return {
    get deferred() {
      return deferredForApply;
    },
    get rateLimitAttempts() {
      return rateLimitAttempts;
    },
    isApplyActive,
    isRateLimited() {
      return rateLimitAttempts > 0 || remainingRateLimitDelayMs() > 0;
    },
    remainingRateLimitDelayMs,
    noteRateLimit(hit: AiProviderRateLimit) {
      rateLimitAttempts += 1;
      const delayMs = computeBackgroundFitBackoffMs(hit, rateLimitAttempts);
      const retryAt = Date.now() + delayMs;
      rateLimitRetryAt = Math.max(rateLimitRetryAt, retryAt);
      return {
        attempt: rateLimitAttempts,
        delayMs: Math.max(delayMs, remainingRateLimitDelayMs()),
        retryAt: rateLimitRetryAt,
      };
    },
    noteScored() {
      rateLimitAttempts = 0;
      rateLimitRetryAt = 0;
    },
    resetRateLimit() {
      rateLimitAttempts = 0;
      rateLimitRetryAt = 0;
    },
    defer,
    clearDefer,
    clearContextSync() {
      deferredContextSync = false;
    },
    tryResume,
    noteApplyBusy,
    onYield(wake: () => void) {
      yieldWaiters.add(wake);
      return () => {
        yieldWaiters.delete(wake);
      };
    },
    waitRateLimitBackoff: createBackoffWaiter(isApplyActive, sleep),
    dispose() {
      clearDefer();
      noteApplyBusy();
      yieldWaiters.clear();
      unsubscribeApplyActivity?.();
    },
  };
}

interface BackoffSleep {
  wake: (() => void) | null;
}

function createBackoffWaiter(
  isApplyActive: () => boolean,
  sleep: BackoffSleep,
) {
  return async function waitRateLimitBackoff(
    delayMs: number,
    signal: AbortSignal,
  ): Promise<"completed" | "yielded"> {
    if (delayMs <= 0) return isApplyActive() ? "yielded" : "completed";
    const sleepController = new AbortController();
    const abortSleep = () => sleepController.abort();
    signal.addEventListener("abort", abortSleep, { once: true });
    sleep.wake = abortSleep;
    try {
      await sleepAbortable(delayMs, sleepController.signal);
      return isApplyActive() ? "yielded" : "completed";
    } catch (sleepError) {
      if (signal.aborted) throw sleepError;
      return "yielded";
    } finally {
      if (sleep.wake === abortSleep) sleep.wake = null;
      signal.removeEventListener("abort", abortSleep);
    }
  };
}

function observeApplyActivity(
  deps: Pick<
    FitApplyCoordinatorDeps,
    "onApplyActivityChange" | "lifetimeSignal"
  >,
  sleep: BackoffSleep,
  yieldWaiters: ReadonlySet<() => void>,
  tryResume: () => void,
) {
  const noteApplyBusy = () => {
    sleep.wake?.();
    for (const wake of [...yieldWaiters]) wake();
  };

  const unsubscribeApplyActivity = deps.onApplyActivityChange?.((busy) => {
    if (deps.lifetimeSignal.aborted) return;
    if (busy) noteApplyBusy();
    else tryResume();
  });

  return { noteApplyBusy, unsubscribeApplyActivity };
}
