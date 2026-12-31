import type { BrowserState } from "./state";

export function idleAutomationCloseTimer(
  state: BrowserState,
): ReturnType<typeof setTimeout> | null {
  return state.idleTeardown.activeTimer;
}

export function clearIdleAutomationCloseTimer(state: BrowserState): void {
  state.idleTeardown.clear();
}

export function scheduleIdleAutomationClose(state: BrowserState): void {
  state.idleTeardown.schedule();
}
