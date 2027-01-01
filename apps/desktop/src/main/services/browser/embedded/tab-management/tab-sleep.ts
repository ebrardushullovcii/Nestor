import type { BrowserState } from "../embedded-browser-state";
import { type BrowserPage } from "../embedded-browser-state";
import {
  clearFocusReleaseTimer,
  scheduleFocusReleaseCheck,
  transitionFocusEmulation,
} from "../window/focus-emulation";

export function isWaitingTab(state: BrowserState, id: string): boolean {
  return (
    (state.parkedTabs.has(id) ||
      [...state.ownedTabs.values()].some((tabs) => tabs.has(id))) &&
    ![...state.operationClaims.values()].some((claim) => claim.tabs.has(id))
  );
}

function isTabIdle(state: BrowserState, id: string): boolean {
  return (
    !state.automationCommands.has(id) && !state.automationIdleUntil.has(id)
  );
}

function scheduleAutomationIdleCheck(
  state: BrowserState,
  page: BrowserPage,
): void {
  const id = page.id;
  state.automationIdleUntil.set(id, Date.now() + 10_000);
  if (state.automationIdleTimers.has(id)) return;
  const arm = (delayMs: number) => {
    const timer = setTimeout(() => {
      state.automationIdleTimers.delete(id);
      const until = state.automationIdleUntil.get(id);
      if (until === undefined) return;
      const remaining = until - Date.now();
      if (remaining > 0) {
        arm(remaining);
        return;
      }
      state.automationIdleUntil.delete(id);
      if (!page.contents.isDestroyed()) syncTabLifecycle(state, page);
    }, delayMs);
    timer.unref();
    state.automationIdleTimers.set(id, timer);
  };
  arm(10_000);
}

export function noteAutomationCommand(
  state: BrowserState,
  id: string,
  active: boolean,
  emulateFocus = true,
  settle = emulateFocus,
): Promise<void> {
  return (
    noteAutomationCommandFast(state, id, active, emulateFocus, settle) ??
    Promise.resolve()
  );
}

/**
 * Synchronous fast path for rapid sequential CDP commands: returns undefined
 * (avoiding Promise allocation and microtask hops) when the page is already
 * awake and no focus transition is required or in flight.
 */
export function noteAutomationCommandFast(
  state: BrowserState,
  id: string,
  active: boolean,
  emulateFocus = true,
  settle = emulateFocus,
): void | Promise<void> {
  const page = state.pageMap.get(id);
  if (!page || page.contents.isDestroyed()) return;
  if (settle && active) {
    state.automationIdleUntil.delete(id);
  }
  if (emulateFocus) {
    const focused = Math.max(
      0,
      (state.focusedAutomationCommands.get(id) ?? 0) + (active ? 1 : -1),
    );
    if (focused) {
      state.focusedAutomationCommands.set(id, focused);
      state.focusReleaseUntil.delete(id);
    } else {
      state.focusedAutomationCommands.delete(id);
    }
  }
  const hasFocused = state.focusedAutomationCommands.has(id);
  const wasDesired = state.focusEmulationDesired.get(id) === true;
  const enableFocusNow = emulateFocus && hasFocused && !wasDesired;
  const scheduleFocusRelease = emulateFocus && !hasFocused && wasDesired;
  if (enableFocusNow) state.focusEmulationDesired.set(id, true);
  const hadCount = state.automationCommands.get(id) ?? 0;
  const count = Math.max(0, hadCount + (active ? 1 : -1));
  if (!active && settle) {
    // Let field autosaves settle before freezing, without keeping focus or
    // painting hidden tabs. Native reads do not cancel this settling window.
    scheduleAutomationIdleCheck(state, page);
  }
  const syncFocus = (after?: Promise<void>): void | Promise<void> => {
    if (enableFocusNow)
      return transitionFocusEmulation(state, page, true, after);
    const previous = state.focusEmulationSync.get(id);
    // Pipelined commands (e.g. mouseMoved -> mousePressed -> mouseReleased)
    // must await the in-flight focus transition in arrival order rather than
    // overtaking the command that started it.
    if (emulateFocus && previous) {
      return after ? after.then(() => previous) : previous;
    }
    return after;
  };
  if (scheduleFocusRelease) {
    scheduleFocusReleaseCheck(state, id);
  }
  if (count > 0) {
    state.automationCommands.set(id, count);
    const epoch = state.pageLifecycleEpoch.get(id) ?? 0;
    const wake = state.pageKnownActive.has(id)
      ? undefined
      : state.tabLifecycle.setFrozen(page.contents, false).then(() => {
          if (
            !page.contents.isDestroyed() &&
            (state.pageLifecycleEpoch.get(id) ?? 0) === epoch
          )
            state.pageKnownActive.add(id);
        });
    return syncFocus(wake);
  }
  state.automationCommands.delete(id);
  const syncAfter = () => {
    if (active || !settle || hadCount === 0) syncTabLifecycle(state, page);
  };
  if (emulateFocus && state.focusEmulationSync.has(id)) {
    const pending = syncFocus();
    if (pending) return pending.then(syncAfter);
  }
  syncAfter();
}

export function syncTabLifecycle(state: BrowserState, page: BrowserPage): void {
  if (page.contents.isDestroyed()) return;
  const visible =
    !state.closed &&
    !state.closing &&
    state.presentation !== "minimized" &&
    state.viewport?.visible &&
    state.activeTabId === page.id;
  // A tab handed to the person is theirs: it is only throttled in the
  // background, never frozen, so an upload or sign-in they started keeps
  // going while they look at another tab.
  const retained =
    !state.personTabs.has(page.id) &&
    (isWaitingTab(state, page.id) ||
      state.heldTabs.has(page.id) ||
      state.finishedTabs.has(page.id));
  const working = [...state.operationClaims.values()].some((claim) =>
    claim.tabs.has(page.id),
  );
  const frozen =
    retained &&
    !working &&
    !visible &&
    !page.contents.isLoading() &&
    isTabIdle(state, page.id);
  if (frozen) {
    state.pageLifecycleEpoch.set(
      page.id,
      (state.pageLifecycleEpoch.get(page.id) ?? 0) + 1,
    );
    state.pageKnownActive.delete(page.id);
    clearFocusReleaseTimer(state, page.id);
    state.focusEmulationDesired.delete(page.id);
  }
  const epoch = state.pageLifecycleEpoch.get(page.id) ?? 0;
  void state.tabLifecycle
    .setFrozen(page.contents, frozen)
    .then(() => {
      if (
        !frozen &&
        !page.contents.isDestroyed() &&
        (state.pageLifecycleEpoch.get(page.id) ?? 0) === epoch
      )
        state.pageKnownActive.add(page.id);
    })
    .catch(() => undefined);
}
