import { reportSelfLimitHit } from "./self-limit";

/** FIFO admission for expensive asynchronous work. Permits always release on failure. */
export function createConcurrencyLimiter(capacity: number) {
  if (!Number.isInteger(capacity) || capacity < 1)
    throw new Error("Concurrency capacity must be a positive integer.");
  let active = 0;
  const waiting: Array<() => void> = [];
  async function acquire(): Promise<() => void> {
    if (active < capacity) active += 1;
    else {
      reportSelfLimitHit({
        limit: "concurrency",
        kind: "concurrency",
        value: capacity,
        where: "core/createConcurrencyLimiter",
      });
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    };
  }
  return {
    acquire,
    async run<T>(operation: () => Promise<T>): Promise<T> {
      const release = await acquire();
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}

/**
 * A limiter whose capacity backs off while the service it guards is refusing
 * for too many requests, and grows back one slot per success. Many callers
 * hitting one limit together halve the capacity once per cool-down, not once
 * each. Holders above a lowered capacity finish; only new starts wait.
 */
export function createAdaptiveConcurrencyLimiter(options: {
  max: number;
  min?: number;
  coolDownMs?: number;
  now?: () => number;
}) {
  let max = options.max;
  const configuredMin = options.min ?? 1;
  let min = Math.min(configuredMin, max);
  if (
    !Number.isInteger(max) ||
    max < 1 ||
    !Number.isInteger(configuredMin) ||
    configuredMin < 1
  )
    throw new Error("Concurrency capacity must be a positive integer.");
  const coolDownMs = options.coolDownMs ?? 10_000;
  const now = options.now ?? Date.now;
  // Track overload backoff separately from `max` so lowering and later raising
  // `max` (e.g. Maximum -> Standard -> Maximum) never erases an unrecovered backoff.
  let overloadCap = Number.POSITIVE_INFINITY;
  const effectiveCapacity = () => Math.max(min, Math.min(max, overloadCap));
  let active = 0;
  let lastDecreaseAt = Number.NEGATIVE_INFINITY;
  const waiting: Array<() => void> = [];
  const wake = () => {
    while (active < effectiveCapacity() && waiting.length > 0) {
      active += 1;
      waiting.shift()?.();
    }
  };
  async function acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (active < effectiveCapacity() && waiting.length === 0) active += 1;
    else {
      reportSelfLimitHit({
        limit: "adaptive_concurrency",
        kind: "concurrency",
        value: effectiveCapacity(),
        where: "core/createAdaptiveConcurrencyLimiter",
      });
      await new Promise<void>((resolve, reject) => {
        const grant = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          const index = waiting.indexOf(grant);
          if (index >= 0) waiting.splice(index, 1);
          reject(
            signal?.reason instanceof Error
              ? signal.reason
              : new DOMException("Aborted", "AbortError"),
          );
        };
        waiting.push(grant);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active -= 1;
      wake();
    };
  }
  return {
    acquire,
    capacity: () => effectiveCapacity(),
    max: () => max,
    active: () => active,
    /** Adjusts the upper bound dynamically (e.g. Speed setting) while preserving overload backoff. */
    setMax(nextMax: number) {
      if (!Number.isInteger(nextMax) || nextMax < 1)
        throw new Error("Concurrency capacity must be a positive integer.");
      max = nextMax;
      min = Math.min(configuredMin, max);
      wake();
    },
    /** The guarded call went through: allow one more at a time again. */
    recordSuccess() {
      if (!Number.isFinite(overloadCap)) return;
      const current = effectiveCapacity();
      if (current < max) {
        overloadCap = current + 1;
        if (overloadCap >= max) overloadCap = Number.POSITIVE_INFINITY;
        wake();
      }
    },
    /** The service refused for load: halve, at most once per cool-down. */
    recordOverload() {
      const at = now();
      if (at - lastDecreaseAt < coolDownMs) return;
      lastDecreaseAt = at;
      overloadCap = Math.max(min, Math.floor(effectiveCapacity() / 2));
    },
  };
}
