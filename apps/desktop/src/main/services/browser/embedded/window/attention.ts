import type { DesktopBrowserAttention } from "@nestor/contracts";
import type { BrowserState } from "../embedded-browser-state";
import { emit } from "./published-state";
import {
  clearIdleAutomationCloseTimer,
  scheduleIdleAutomationClose,
} from "../automation/idle-close";

export function setApplicationHandoff(
  state: BrowserState,
  tabId: string,
  attention: DesktopBrowserAttention | null,
): void {
  if (attention && state.pageMap.has(tabId)) {
    clearIdleAutomationCloseTimer(state);
    state.applicationHandoffs.set(tabId, attention);
    state.tabAttentions.delete(tabId);
    if (state.attentionTabId === tabId) {
      state.attention = null;
      state.attentionTabId = null;
    }
  } else {
    state.applicationHandoffs.delete(tabId);
    state.tabAttentions.delete(tabId);
    scheduleIdleAutomationClose(state);
  }
  emit(state);
}

export function requestAttention(
  state: BrowserState,
  attention: DesktopBrowserAttention,
  tabId: string | null = state.activeTabId,
): void {
  clearIdleAutomationCloseTimer(state);
  if (tabId && state.parkedTabs.has(tabId)) {
    state.parkedTabs.set(tabId, attention);
  } else if (tabId) {
    state.tabAttentions.set(tabId, attention);
    if (state.attentionTabId === tabId) {
      state.attention = null;
      state.attentionTabId = null;
    }
  } else {
    state.attention = attention;
    state.attentionTabId = null;
  }
  emit(state);
}
