import { AsyncLocalStorage } from "node:async_hooks";
import type {
  ModelRequestEvent,
  ModelRequestHttpError,
} from "./model-request-transport";

const events = new AsyncLocalStorage<{
  waiting: Set<object>;
  onProgress: (waiting: boolean) => void;
  onRequestRejected?: ((error: ModelRequestHttpError) => void) | undefined;
}>();

/** Progress for all model calls in an operation, including nested helpers. */
export function withModelProviderProgress<T>(
  onProgress: (waiting: boolean) => void,
  work: () => T,
  onRequestRejected?: (error: ModelRequestHttpError) => void,
): T {
  return events.run(
    { waiting: new Set(), onProgress, onRequestRejected },
    work,
  );
}

export function recordModelRequestRejection(
  error: ModelRequestHttpError,
): void {
  events.getStore()?.onRequestRejected?.(error);
}

export function recordModelRequestEvent(
  event: ModelRequestEvent,
  request: object,
): void {
  const scope = events.getStore();
  if (!scope) return;
  const before = scope.waiting.size > 0;
  if (event.type === "waiting") scope.waiting.add(request);
  else if (event.type === "attempt_started") scope.waiting.delete(request);
  const waiting = scope.waiting.size > 0;
  if (before !== waiting) scope.onProgress(waiting);
}

export interface ModelRequestYieldControl {
  /** True when background work should yield before taking a provider slot or retrying. */
  shouldYield: () => boolean;
  /** Optional subscription invoked immediately when yield becomes true. */
  onYield?: (wake: () => void) => () => void;
  /** Initial retry attempt offset preserved across yields so backoff does not reset to 0. */
  initialAttempt?: number;
}

const yieldControls = new AsyncLocalStorage<
  ModelRequestYieldControl | undefined
>();

/**
 * Marks nested model requests as yieldable background work: before acquiring a
 * provider slot or starting a retry attempt, `performModelRequest` checks
 * `control.shouldYield()` and exits cleanly with `ModelRequestYieldedError`
 * instead of competing with higher-priority requests (such as active Apply).
 */
export function withModelRequestYield<T>(
  control: ModelRequestYieldControl,
  work: () => T,
): T {
  return yieldControls.run(control, work);
}

/**
 * Clears any inherited background yield scope so non-background callbacks or
 * workers (e.g. Apply workers started from synchronous store notifications)
 * never inherit a caller's yield control.
 */
export function withoutModelRequestYield<T>(work: () => T): T {
  return yieldControls.run(undefined, work);
}

export function currentModelRequestYield():
  | ModelRequestYieldControl
  | undefined {
  return yieldControls.getStore();
}

export function finishModelRequestProgress(request: object): void {
  recordModelRequestEvent({ type: "attempt_started", attempt: 0 }, request);
}
