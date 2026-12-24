import type { LiveCaptionDelay } from "@nestor/contracts";

/** Shown from here until they are nearly level again. */
const SHOW_MS = 2000;
const HIDE_MS = 1000;
/** Loading the model at the start of a call is normal. */
const LOADING_MS = 3000;

const ago = (ms: number) =>
  ms < 90_000 ? Math.round(ms / 1000) + " s" : Math.round(ms / 60_000) + " min";

/** Says how far the words are behind the call, and stops when they aren’t. */
export function captionDelay(
  publish: (delay: LiveCaptionDelay | null) => void,
) {
  let shown: LiveCaptionDelay | null = null;
  let worked = false;
  let stopped = "";
  function show(next: LiveCaptionDelay | null) {
    if (next?.message === shown?.message) return;
    shown = next;
    publish(next);
  }
  function current(ms: number): LiveCaptionDelay | null {
    if (stopped)
      return {
        state: "stopped",
        message:
          "Captions stopped. Nestor keeps the sound and tries again." +
          (worked ? "" : " " + stopped),
      };
    if (!worked)
      return ms > LOADING_MS
        ? { state: "starting", message: "Captions are starting…" }
        : null;
    return ms > (shown ? HIDE_MS : SHOW_MS)
      ? {
          state: "behind",
          message: `Captions are ${ago(ms)} behind, catching up`,
        }
      : null;
  }
  return {
    update: (ms: number) => show(current(ms)),
    working() {
      worked = true;
      stopped = "";
    },
    /** One engine that stops is replaced at once, so it only counts as a delay. */
    failed(times: number, reason: string) {
      if (times > (worked ? 2 : 1)) stopped = reason;
    },
    clear: () => show(null),
  };
}
