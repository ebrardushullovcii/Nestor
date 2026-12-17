/**
 * Debounced idle teardown timer for the embedded automation browser.
 *
 * Keeps automation warm across short back-to-back waves while ensuring
 * placeholder tabs, backstage windows, and registered site Service Workers
 * are torn down automatically once the browser stays idle with no retained
 * pages or active user presentation.
 */
export const IDLE_AUTOMATION_CLOSE_MS = 15_000;

export interface IdleAutomationTeardownOptions {
  delayMs?: number;
  canClose: () => boolean;
  onIdleClose: () => void;
}

export class IdleAutomationTeardown {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly delayMs: number;
  private readonly canClose: () => boolean;
  private readonly onIdleClose: () => void;

  constructor(options: IdleAutomationTeardownOptions) {
    this.delayMs = Math.max(
      0,
      options.delayMs ?? IDLE_AUTOMATION_CLOSE_MS,
    );
    this.canClose = options.canClose;
    this.onIdleClose = options.onIdleClose;
  }

  get pending(): boolean {
    return this.timer !== null;
  }

  get activeTimer(): ReturnType<typeof setTimeout> | null {
    return this.timer;
  }

  clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  schedule(): void {
    this.clear();
    if (!this.canClose()) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.canClose()) return;
      this.onIdleClose();
    }, this.delayMs);
    this.timer.unref?.();
  }
}
