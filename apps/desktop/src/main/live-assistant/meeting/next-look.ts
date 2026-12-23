/** People often join after pressing Start, so keep looking during the call. */
const LOOK_MS = 8000;
/** A meeting that couldn't be seen is tried again this often. */
const RETRY_MS = 5000;
/** A reload takes a moment, a browser update or restart up to half a minute. */
const BACK_MS = [600, 1000, 1500, 2000, 3000];
const LATER_MS = 6000;

/** The one timer that says when to look for the meeting again. */
export class NextLook {
  /** Looked for the lost meeting this often. */
  tries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When that timer was set to go off, to bring it forward but never back. */
  private due = 0;
  constructor(private readonly look: () => void) {}
  get lastTry() {
    return this.tries >= BACK_MS.length - 1;
  }
  get gaveUp() {
    return this.tries >= BACK_MS.length;
  }
  plan(what: "lost" | "failing" | "nothing") {
    const wait = {
      lost: BACK_MS[this.tries] ?? LATER_MS,
      failing: RETRY_MS,
      nothing: LOOK_MS,
    }[what];
    const due = Date.now() + wait;
    if (this.due && this.due <= due) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(this.look, wait);
  }
  stop() {
    clearTimeout(this.timer);
    this.due = 0;
  }
}
