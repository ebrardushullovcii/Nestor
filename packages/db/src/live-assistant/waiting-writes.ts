import type { DatabaseSync } from "node:sqlite";

/** Another program holds the file, or the disk is full. Both can pass. */
const PASSING = [5, 6, 13];
const AGAIN_MS = 200;
/** A backup or a virus scanner is done before this. */
const LASTS_MS = 5_000;
/** The last chance, when the app closes. */
const CLOSING_MS = 5_000;

const passes = (error: unknown) =>
  error instanceof Error &&
  "errcode" in error &&
  // The lowest byte is the kind of error.
  PASSING.includes(Number(error.errcode) & 0xff);

/**
 * Everything a call writes, in order. What can't be written at this moment
 * waits here and is written as soon as it can, so nothing else has to wait.
 */
export function waitingWrites(database: DatabaseSync) {
  let waiting: (() => void)[] = [];
  let since = 0;
  let lasts = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tell: (lasts: boolean) => void = () => undefined;

  function say(next: boolean) {
    if (lasts === next) return;
    lasts = next;
    tell(next);
  }
  /** Writes what waits. False while the file can't be written. */
  function catchUp() {
    clearTimeout(timer);
    for (let next = waiting[0]; next; next = waiting[0]) {
      try {
        next();
      } catch (error) {
        if (!passes(error)) {
          waiting.shift();
          throw error;
        }
        since ||= Date.now();
        timer = setTimeout(later, AGAIN_MS);
        return false;
      }
      waiting.shift();
    }
    since = 0;
    say(false);
    return true;
  }
  function later() {
    if (!catchUp() && Date.now() - since >= LASTS_MS) say(true);
  }
  return {
    write: (operation: () => void) => {
      waiting.push(operation);
      catchUp();
    },
    /** Told when saving has been impossible for a while, and when it is over. */
    watch: (listener: typeof tell) => {
      tell = listener;
    },
    close: () => {
      database.exec(`PRAGMA busy_timeout = ${CLOSING_MS}`);
      catchUp();
      clearTimeout(timer);
      waiting = [];
    },
  };
}
