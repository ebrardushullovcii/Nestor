import type { BrowserState } from "../embedded-browser-state";
import { type ActivityHooks } from "../embedded-browser-state";
import { emit } from "../window/published-state";
import { abortOperations } from "./stop-automation";

export function setActivityHooks(
  state: BrowserState,
  hooks: ActivityHooks,
): void {
  state.activityHooks = hooks;
}

export function syncActivityPaused(state: BrowserState, paused: boolean): void {
  state.activityPaused = paused;
  if (paused) {
    state.idleTeardown.clear();
    abortOperations(
      state,
      "Stopped because you paused Job Finder. Resume activity when you are ready.",
    );
  } else {
    state.idleTeardown.schedule();
  }
  emit(state);
}

/** True after the person deliberately closed the browser mid-run until a new explicit start. */
export function isClosedByPerson(state: BrowserState): boolean {
  return state.closedByPerson;
}

/**
 * A deliberate start (Search now, Apply, Check source) after the person
 * closed the browser mid-run: new work may open it again.
 */
export function clearPersonPause(state: BrowserState): void {
  if (!state.closedByPerson) return;
  state.closedByPerson = false;
  state.idleTeardown.schedule();
  emit(state);
}

export function automationRefused(state: BrowserState): boolean {
  return state.activityPaused || state.closedByPerson || state.closing;
}
