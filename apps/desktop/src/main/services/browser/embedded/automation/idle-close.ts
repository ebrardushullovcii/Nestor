import type { BrowserState } from "../embedded-browser-state";

export function clearIdleAutomationCloseTimer(state: BrowserState): void {
  state.idleTeardown.clear();
}

export function scheduleIdleAutomationClose(state: BrowserState): void {
  state.idleTeardown.schedule();
}
