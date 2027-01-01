import type { BrowserState } from "../embedded-browser-state";
import { type BrowserPage } from "../embedded-browser-state";

/** Short burst window to coalesce focus emulation across sequential input steps. */
const FOCUS_RELEASE_COALESCE_MS = 150;

export function clearFocusReleaseTimer(state: BrowserState, id: string): void {
  state.focusReleaseUntil.delete(id);
  const timer = state.focusReleaseTimers.get(id);
  if (timer) clearTimeout(timer);
  state.focusReleaseTimers.delete(id);
}

export function scheduleFocusReleaseCheck(
  state: BrowserState,
  id: string,
): void {
  state.focusReleaseUntil.set(id, Date.now() + FOCUS_RELEASE_COALESCE_MS);
  if (state.focusReleaseTimers.has(id)) return;
  const arm = (delayMs: number) => {
    const timer = setTimeout(() => {
      state.focusReleaseTimers.delete(id);
      const until = state.focusReleaseUntil.get(id);
      if (
        until === undefined ||
        state.focusedAutomationCommands.has(id) ||
        !state.focusEmulationDesired.get(id)
      ) {
        state.focusReleaseUntil.delete(id);
        return;
      }
      const remaining = until - Date.now();
      if (remaining > 0) {
        arm(remaining);
        return;
      }
      state.focusReleaseUntil.delete(id);
      void flushFocusRelease(state, id).catch(() => undefined);
    }, delayMs);
    timer.unref();
    state.focusReleaseTimers.set(id, timer);
  };
  arm(FOCUS_RELEASE_COALESCE_MS);
}

export function transitionFocusEmulation(
  state: BrowserState,
  page: BrowserPage,
  enabled: boolean,
  after?: Promise<void>,
): Promise<void> {
  const id = page.id;
  const previous = state.focusEmulationSync.get(id);
  const ready = after
    ? previous
      ? after.then(() => previous.catch(() => undefined))
      : after
    : (previous?.catch(() => undefined) ?? Promise.resolve());
  const run = ready.then(async () => {
    if (page.contents.isDestroyed()) return;
    if (!enabled && !page.contents.debugger.isAttached()) return;
    state.bridge?.noteFocusEmulation?.(id, enabled);
    try {
      await page.contents.debugger.sendCommand(
        "Emulation.setFocusEmulationEnabled",
        { enabled },
      );
    } catch (error) {
      state.bridge?.noteFocusEmulation?.(id, !enabled);
      if (state.focusEmulationDesired.get(id) === enabled) {
        if (enabled) state.focusEmulationDesired.delete(id);
        else state.focusEmulationDesired.set(id, true);
      }
      throw error;
    }
  });
  state.focusEmulationSync.set(id, run);
  const clear = () => {
    if (state.focusEmulationSync.get(id) === run) {
      state.focusEmulationSync.delete(id);
    }
  };
  // The caller receives the original failure. Cleanup must not create
  // another rejected promise when the tab closes mid-command.
  void run.then(clear, clear);
  return run;
}

export function flushFocusRelease(
  state: BrowserState,
  id: string,
): Promise<void> {
  clearFocusReleaseTimer(state, id);
  if (
    state.focusedAutomationCommands.has(id) ||
    !state.focusEmulationDesired.get(id)
  )
    return Promise.resolve();
  state.focusEmulationDesired.delete(id);
  const page = state.pageMap.get(id);
  if (
    !page ||
    page.contents.isDestroyed() ||
    !page.contents.debugger.isAttached()
  )
    return Promise.resolve();
  return transitionFocusEmulation(state, page, false);
}
