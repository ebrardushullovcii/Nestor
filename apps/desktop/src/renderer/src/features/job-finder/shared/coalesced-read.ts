interface CoalescedRead {
  /** Reads at once, for something the person did. */
  now(): void;
  /** Reads within the gap: a burst of changes becomes one read. */
  soon(): void;
  stop(): void;
}

/**
 * Runs one read at a time after store changes. A search changes the store
 * several times a second, and a read per change keeps the main process busy.
 * A change that arrives during a read is read once more when it ends.
 */
export function createCoalescedRead(
  read: () => Promise<void>,
  gapMs: number,
): CoalescedRead {
  let stopped = false;
  let reading = false;
  let again: "now" | "soon" | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const settle = () => {
    reading = false;
    const next = again;
    again = null;
    if (stopped || next === null) return;
    if (next === "now") now();
    else soon();
  };
  const now = () => {
    if (stopped) return;
    clearTimer();
    if (reading) {
      again = "now";
      return;
    }
    reading = true;
    void read().then(settle, settle);
  };
  const soon = () => {
    if (stopped) return;
    if (reading) {
      again ??= "soon";
      return;
    }
    timer ??= setTimeout(now, gapMs);
  };
  return {
    now,
    soon,
    stop: () => {
      stopped = true;
      clearTimer();
    },
  };
}
