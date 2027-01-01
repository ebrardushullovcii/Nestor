import type { WebContents } from "electron";

/** Serialize sleep/wake commands so an old freeze cannot overtake a new read. */
export class TabLifecycle {
  private readonly states = new Map<
    number,
    { frozen: boolean; requested: boolean; pending: Promise<void> }
  >();

  setFrozen(contents: WebContents, requested: boolean): Promise<void> {
    if (contents.isDestroyed()) return Promise.resolve();
    const attached = contents.debugger.isAttached();
    let state = this.states.get(contents.id);
    if (!state) {
      state = { frozen: false, requested: false, pending: Promise.resolve() };
      this.states.set(contents.id, state);
    } else if (!attached && state.frozen) {
      // Detaching DevTools resets Chromium's Page.setWebLifecycleState override
      // back to active; reflect that so waking a detached tab never re-attaches
      // an orphaned debugger and re-freezing re-runs GC and freeze.
      state.frozen = false;
      if (state.requested) state.requested = false;
    }
    if (state.requested === requested) return state.pending;
    state.requested = requested;
    const current = state;
    current.pending = current.pending
      .catch(() => undefined)
      .then(async () => {
        if (this.states.get(contents.id) !== current || contents.isDestroyed())
          return;
        if (!contents.debugger.isAttached()) {
          if (current.frozen) current.frozen = false;
          if (!requested) return;
          contents.debugger.attach("1.3");
        }
        if (current.frozen === requested) return;
        if (requested) {
          // Focus emulation holds a visible capture and prevents freezing.
          // Release it on this page before asking Chromium to freeze it.
          await contents.debugger.sendCommand(
            "Emulation.setFocusEmulationEnabled",
            { enabled: false },
          );
          // Collect unreachable V8/Blink garbage before freezing so idle
          // waiting forms do not pin transient script heaps in RAM. Live DOM,
          // answers, and uploaded files stay untouched. Skip if already waking.
          if (
            this.states.get(contents.id) === current &&
            !contents.isDestroyed() &&
            current.requested === requested
          ) {
            let gcTimer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
              contents.debugger
                .sendCommand("HeapProfiler.collectGarbage")
                .catch(() => undefined),
              new Promise<void>((resolve) => {
                gcTimer = setTimeout(resolve, 500);
                gcTimer.unref?.();
              }),
            ]).finally(() => clearTimeout(gcTimer));
          }
          if (
            this.states.get(contents.id) !== current ||
            contents.isDestroyed()
          )
            return;
        }
        await contents.debugger.sendCommand("Page.setWebLifecycleState", {
          state: requested ? "frozen" : "active",
        });
        if (this.states.get(contents.id) === current)
          current.frozen = requested;
      })
      .catch((error: unknown) => {
        // A failed command must not be cached as the answer to every later
        // request for the same state: the next wake has to try again.
        if (
          this.states.get(contents.id) === current &&
          current.requested === requested
        )
          current.requested = current.frozen;
        throw error;
      });
    return current.pending;
  }

  forget(contentsId: number): void {
    this.states.delete(contentsId);
  }

  clear(): void {
    this.states.clear();
  }
}
