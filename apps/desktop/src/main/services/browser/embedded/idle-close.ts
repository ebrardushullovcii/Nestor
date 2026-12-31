import type { BrowserState } from "./state";

export function clearIdleAutomationCloseTimer(state: BrowserState): void {
  state.idleTeardown.clear();
}

export function scheduleIdleAutomationClose(state: BrowserState): void {
  state.idleTeardown.schedule();
}
