import {
  LOOKUP_REQUEST_MAX_AGE_MS,
  type ControlRequests,
} from "../control-requests";

/** Silence in the observed list state before reporting that it stopped progressing. */
export const IDLE_MS = 5_000;

/** A list unchanged this long, and not loading, has finished drawing. */
export const STABLE_MS = 700;

/** Static local pickers with visible choices and zero network traffic settle faster. */
export const STATIC_PICKER_STABLE_MS = 120;

/** An empty picker may still be waiting to start its initial lookup. */
export const EMPTY_PICKER_GRACE_MS = 1_200;

export const POLL_MS = 25;

export const abortError = (reason: unknown): Error =>
  reason instanceof Error
    ? reason
    : new DOMException(
        typeof reason === "string" ? reason : "Aborted",
        "AbortError",
      );

export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal.reason));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export function lookupTiming(
  requests: ControlRequests,
  stableSince: number,
  idleMs: number,
  busy: boolean,
) {
  const now = Date.now();
  const { pending, lastAt } = requests.activity();
  const stableFor = now - stableSince;
  const quietFor = pending ? 0 : now - Math.max(stableSince, lastAt);
  // Network activity can postpone early settling. Only a change in the
  // observed control/list can restart its idle window.
  const quiet = quietFor >= STABLE_MS;
  const domIdleMs = busy && !quiet ? LOOKUP_REQUEST_MAX_AGE_MS : IDLE_MS;
  return {
    stableFor,
    quiet,
    idleAfter:
      stableFor >= domIdleMs ? domIdleMs : quietFor >= idleMs ? idleMs : null,
  };
}
