import type { BrowserState } from "../embedded-browser-state";
import { type BrowserPage } from "../embedded-browser-state";
import { scheduleCoalescedEmit, emit } from "../window/published-state";
import { scheduleIdleAutomationClose } from "../automation/idle-close";
import { hasTabCapacity } from "../tab-management/tab-counts";
import { clearFocusReleaseTimer } from "../window/focus-emulation";
import { clearPreparedFormSyncTimer } from "../application-forms/prepared-form-saves";
import { isBackstageOnlyState, layout } from "../window/page-placement";
import {
  activeWaitingHeadroom,
  waitingFormsBeyond,
} from "../application-forms/waiting-forms";
import { removePage, closeIdleFinishedTabs } from "./close-page";
import { setPresentation } from "../window/presentation";
import { runReduceWaitingFormMemory } from "../application-forms/waiting-memory";

/** Drops everything kept about a tab once Electron destroyed it. */
export function forgetPage(state: BrowserState, page: BrowserPage): void {
  state.closingTabs.delete(page.id);
  state.passwordManager?.forget(page.id);
  const idleTimer = state.automationIdleTimers.get(page.id);
  if (idleTimer) clearTimeout(idleTimer);
  state.automationIdleTimers.delete(page.id);
  state.automationIdleUntil.delete(page.id);
  clearFocusReleaseTimer(state, page.id);
  state.focusEmulationDesired.delete(page.id);
  state.automationCommands.delete(page.id);
  state.focusedAutomationCommands.delete(page.id);
  state.focusEmulationSync.delete(page.id);
  state.pageKnownActive.delete(page.id);
  state.pageLifecycleEpoch.delete(page.id);
  state.tabLifecycle.forget(page.contents.id);
  state.applicationTabLabels.delete(page.id);
  state.applicationHandoffs.delete(page.id);
  state.tabAttentions.delete(page.id);
  if (state.attentionTabId === page.id) {
    state.attention = null;
    state.attentionTabId = null;
  }
  if (state.unboundSendNotice?.tabId === page.id)
    state.unboundSendNotice = null;
  const wasActive = state.activeTabId === page.id;
  const hadVisibleTab = !isBackstageOnlyState(state);
  removePage(state, page.id);
  state.finishedTabs.delete(page.id);
  state.releasedOwnedTabs.delete(page.id);
  let preparedFormBecameSingleTab = false;
  for (const [owner, tabs] of state.ownedTabs) {
    const deleted = tabs.delete(page.id);
    if (tabs.size === 0) {
      clearPreparedFormSyncTimer(state, owner);
      state.ownedTabs.delete(owner);
      state.preparedForms.delete(owner);
      state.preparedFormMarkedAt.delete(owner);
      state.questionOnlyForms.delete(owner);
      state.applicationTabsClosed?.(owner);
    } else if (deleted && tabs.size === 1 && state.preparedForms.has(owner)) {
      preparedFormBecameSingleTab = true;
    }
  }
  state.agentPresses.forget(page.id);
  state.personInputTabs.delete(page.id);
  state.personInputAt.delete(page.id);
  state.personSendPressedAt.delete(page.id);
  state.personSendContext.delete(page.id);
  const wasParked = state.parkedTabs.delete(page.id);
  state.heldTabs.delete(page.id);
  state.personTabs.delete(page.id);
  state.lentTabs.delete(page.id);
  for (const claim of state.operationClaims.values())
    claim.tabs.delete(page.id);
  if (state.sentTabs.delete(page.id) && state.sentTabs.size === 0) {
    const left = [...state.pageMap.values()].some(
      (other) => !other.contents.isDestroyed(),
    );
    if (!left) setPresentation(state, "minimized");
  }
  if (wasParked && !state.closing)
    closeIdleFinishedTabs(state, { keepActive: true });
  if (page.host && !page.host.isDestroyed()) {
    try {
      page.host.contentView.removeChildView(page.view);
    } catch {
      /* Native view or host may already be torn down. */
    }
  }
  page.host = null;
  if (
    !state.closing &&
    ((state.memoryCleanupWaitingForCapacity && hasTabCapacity(state)) ||
      (preparedFormBecameSingleTab &&
        waitingFormsBeyond(
          state,
          state.operations.size === 0
            ? state.liveWaitingLimit
            : state.liveWaitingLimit + activeWaitingHeadroom(state),
        ).size > 0))
  ) {
    state.memoryCleanupWaitingForCapacity = false;
    void runReduceWaitingFormMemory(state, false, {
      deferExcessWhileActive: true,
    }).catch(() => undefined);
  }
  scheduleIdleAutomationClose(state);
  const presentationChanged = hadVisibleTab && isBackstageOnlyState(state);
  if (wasActive && hadVisibleTab && !isBackstageOnlyState(state)) {
    layout(state);
  }
  if (!state.closing) {
    if (
      !presentationChanged &&
      (state.presentation === "minimized" ||
        (!wasActive && state.operations.size > 0))
    ) {
      scheduleCoalescedEmit(state);
    } else {
      emit(state);
    }
  }
}
