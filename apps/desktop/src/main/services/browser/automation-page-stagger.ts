/**
 * Serializes and staggers concurrent backstage automation tab creation across
 * macrotask yields so parallel search/apply page startups never pack multiple
 * Chromium WebContentsView allocations, addChildView calls, initial loads, and
 * CDP attachments into a single blocking Electron main-process tick.
 */
export interface DeferredPagePhases {
  destination?: string;
  announce?: () => void;
  finish?: () => void;
}

export class AutomationPageStaggerQueue {
  private queue: Promise<void> = Promise.resolve();
  private lastCreatedAt = 0;
  private readonly pendingTimers = new Set<{
    timer: ReturnType<typeof setTimeout>;
    wake: () => void;
  }>();

  constructor(private readonly staggerMs: number) {}

  noteCreated(): void {
    this.lastCreatedAt = Date.now();
  }

  reset(): void {
    this.cancelPending();
    this.lastCreatedAt = 0;
  }

  cancelPending(): void {
    for (const entry of [...this.pendingTimers]) entry.wake();
  }

  yieldMs(delayMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const entry = {
        timer: undefined as unknown as ReturnType<typeof setTimeout>,
        wake: () => {
          clearTimeout(entry.timer);
          this.pendingTimers.delete(entry);
          resolve();
        },
      };
      entry.timer = setTimeout(entry.wake, Math.max(0, delayMs));
      entry.timer.unref?.();
      this.pendingTimers.add(entry);
    });
  }

  enqueue<T>(
    options: {
      ensureOpen: () => void;
      isStillValid: (page: T) => boolean;
      create: (deferred: DeferredPagePhases) => T;
      cleanupOnAbort: (page: T) => void;
    },
  ): Promise<T> {
    const run = async (): Promise<T> => {
      options.ensureOpen();
      const elapsed =
        this.lastCreatedAt > 0
          ? Date.now() - this.lastCreatedAt
          : this.staggerMs;
      const waitMs = this.staggerMs - elapsed;
      if (waitMs > 0) {
        await this.yieldMs(waitMs);
        options.ensureOpen();
      }
      const deferred: DeferredPagePhases = {};
      const page = options.create(deferred);
      if (deferred.announce || deferred.finish) {
        await this.yieldMs(0);
        if (!options.isStillValid(page)) {
          options.cleanupOnAbort(page);
          options.ensureOpen();
          throw new Error("The new browser page closed before it was ready.");
        }
        // For blank targets (Playwright context.newPage()), kick off about:blank
        // before announcing to CDP so the initial load never races Playwright's
        // subsequent Page.navigate and each heavy phase runs in its own tick.
        if (deferred.destination === "about:blank") {
          deferred.finish?.();
          await this.yieldMs(0);
          if (!options.isStillValid(page)) {
            options.cleanupOnAbort(page);
            options.ensureOpen();
            throw new Error("The new browser page closed before it was ready.");
          }
          deferred.announce?.();
        } else {
          deferred.announce?.();
          deferred.finish?.();
        }
      }
      this.lastCreatedAt = Date.now();
      return page;
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
