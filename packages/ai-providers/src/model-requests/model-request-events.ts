import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelRequestEvent } from "../transport/model-request-options";
import type { ModelRequestHttpError } from "../transport/model-request-errors";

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

/**
 * What a model request is waiting on before the model has said anything:
 * `waiting` for a provider slot, a Retry-After or the provider's first
 * output, `reconnecting` once an attempt failed and until a later attempt
 * streams output. Concurrent requests report `reconnecting` first; nothing
 * (null) once every request made model progress or ended.
 */
export type ModelRequestWait = "waiting" | "reconnecting";

const waits = new AsyncLocalStorage<{
  requests: Map<object, ModelRequestWait>;
  current: ModelRequestWait | null;
  onChange: (wait: ModelRequestWait | null) => void;
}>();

/** Reports the transient wait of every model call made inside `work`. */
export function withModelRequestWait<T>(
  onChange: (wait: ModelRequestWait | null) => void,
  work: () => T,
): T {
  return waits.run({ requests: new Map(), current: null, onChange }, work);
}

function setModelRequestWait(
  request: object,
  wait: ModelRequestWait | null,
): void {
  const scope = waits.getStore();
  if (!scope || scope.requests.get(request) === (wait ?? undefined)) return;
  if (wait) scope.requests.set(request, wait);
  else scope.requests.delete(request);
  const values = [...scope.requests.values()];
  const current = values.includes("reconnecting")
    ? "reconnecting"
    : values.length
      ? "waiting"
      : null;
  if (current === scope.current) return;
  scope.current = current;
  try {
    scope.onChange(current);
  } catch {
    /* Status observers cannot change a model request. */
  }
}

/** The model streamed real output: this request is no longer waiting. */
export function recordModelRequestProgress(request: object): void {
  setModelRequestWait(request, null);
}

export function recordModelRequestEvent(
  event: ModelRequestEvent,
  request: object,
): void {
  // A started attempt still waits until the model streams output; a retry
  // stays `reconnecting` through its backoff and its next attempt.
  if (event.type === "retry_scheduled")
    setModelRequestWait(request, "reconnecting");
  else if (waits.getStore()?.requests.get(request) !== "reconnecting")
    setModelRequestWait(request, "waiting");
  recordProviderWait(event, request);
}

/** The boolean observer: true only while a request waits for its turn. */
function recordProviderWait(event: ModelRequestEvent, request: object): void {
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
  recordProviderWait({ type: "attempt_started", attempt: 0 }, request);
  setModelRequestWait(request, null);
}
