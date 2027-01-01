import type { BrowserState } from "../embedded-browser-state";

export function disconnectAutomation(state: BrowserState): void {
  state.connectionGeneration += 1;
  state.automationPageStagger.cancelPending();
  state.bridge?.close();
  state.bridge = null;
  state.connection = null;
}

export function abortOperations(state: BrowserState, message: string): void {
  for (const controller of state.operations.keys())
    controller.abort(new DOMException(message, "AbortError"));
  disconnectAutomation(state);
}
