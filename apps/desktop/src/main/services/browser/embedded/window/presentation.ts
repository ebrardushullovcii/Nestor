import type {
  DesktopBrowserState,
  DesktopBrowserViewport,
} from "@nestor/contracts";
import type { BrowserState } from "../embedded-browser-state";
import {
  clearIdleAutomationCloseTimer,
  scheduleIdleAutomationClose,
} from "../automation/idle-close";
import { layout } from "./page-placement";
import { closeIdleFinishedTabs } from "../page-lifecycle/close-page";

export function setViewport(
  state: BrowserState,
  viewport: DesktopBrowserViewport,
): void {
  state.viewport = state.presentation === "minimized" ? null : viewport;
  if (state.presentation !== "minimized" && state.viewport?.visible) {
    clearIdleAutomationCloseTimer(state);
  }
  layout(state);
}

export function setPresentation(
  state: BrowserState,
  presentation: DesktopBrowserState["presentation"],
): void {
  if (presentation === state.presentation) return;
  state.presentation = presentation;
  state.viewport = null;
  if (presentation === "minimized" && !state.closing) {
    closeIdleFinishedTabs(state, { keepActive: false });
    scheduleIdleAutomationClose(state);
  } else if (presentation !== "minimized") {
    clearIdleAutomationCloseTimer(state);
  }
}
