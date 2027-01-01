import type { BrowserState } from "../embedded-browser-state";
import { emit } from "../window/published-state";
import { scheduleIdleAutomationClose } from "../automation/idle-close";
import { isApplicationTab, parkedFlowTabs } from "../tab-management/tab-facts";
import { clearFocusReleaseTimer } from "../window/focus-emulation";
import { flushPreparedFormsForTab } from "../application-forms/prepared-form-saves";
import { layout } from "../window/page-placement";
import { nextPreparedFormOrder } from "../application-forms/waiting-forms";

/**
 * A finished search source's leftover tabs (a listing a site opened in a
 * new tab, a popup) close now unless the person is looking at one. Left
 * for the person to close, they piled up to the tab limit over a long
 * search, a renderer process each, and the search then waited for a tab.
 */
export function markFinishedTabs(
  state: BrowserState,
  tabIds: readonly string[],
): void {
  const handoffTabs = parkedFlowTabs(state);
  for (const id of tabIds) {
    state.finishedTabs.add(id);
    if (
      handoffTabs.has(id) &&
      !state.parkedTabs.has(id) &&
      !state.lentTabs.has(id)
    )
      state.bridge?.releasePage(id);
  }
  closeIdleFinishedTabs(state, { keepActive: true });
}

export function closeIdleFinishedTabs(
  state: BrowserState,
  options: { keepActive: boolean },
): number {
  if (!state.finishedTabs.size) return 0;
  const handoffTabs = parkedFlowTabs(state);
  let closed = 0;
  for (const id of state.finishedTabs) {
    if (
      (options.keepActive &&
        id === state.activeTabId &&
        state.presentation !== "minimized" &&
        state.viewport?.visible) ||
      state.heldTabs.has(id) ||
      handoffTabs.has(id) ||
      state.personTabs.has(id) ||
      state.personInputTabs.has(id) ||
      state.lentTabs.has(id) ||
      [...state.operationClaims.values()].some((claim) => claim.tabs.has(id))
    )
      continue;
    closePage(state, id);
    closed += 1;
    state.finishedTabs.delete(id);
  }
  return closed;
}

export function removePage(state: BrowserState, id: string): void {
  const openerId = state.pageMap.get(id)?.openerId;
  const notice = state.parkedTabs.get(id);
  // An OAuth popup may close itself after redirecting the discovery page.
  // Carry the task back to its own retained opener before idle cleanup.
  if (
    notice?.handoff?.source &&
    openerId &&
    state.finishedTabs.has(openerId) &&
    !state.parkedTabs.has(openerId) &&
    !isApplicationTab(state, openerId) &&
    !state.personTabs.has(openerId)
  )
    state.parkedTabs.set(openerId, notice);
  state.pageMap.delete(id);
  // A reopened Needs you tab can reuse the old id. It did not open these popups.
  for (const page of state.pageMap.values())
    if (page.openerId === id) delete page.openerId;
  if (state.activeTabId !== id) return;

  // A sign-in popup returns to its own form, even if another job opened later.
  const opener = openerId && state.pageMap.get(openerId);
  state.activeTabId =
    opener &&
    !state.closingTabs.has(opener.id) &&
    !opener.contents.isDestroyed()
      ? opener.id
      : ([...state.pageMap.values()].findLast(
          (page) =>
            !state.closingTabs.has(page.id) && !page.contents.isDestroyed(),
        )?.id ?? null);
}

export function selectPage(state: BrowserState, id: string): void {
  if (!state.pageMap.has(id) || state.closingTabs.has(id)) return;
  const previousTabId = state.activeTabId;
  state.activeTabId = id;
  if (state.viewport?.visible)
    closeIdleFinishedTabs(state, { keepActive: true });
  // Opening a waiting form makes it one of the most recent, kept live,
  // including a question-only form the person chose to look at.
  for (const [owner, tabs] of state.ownedTabs)
    if (tabs.has(id) && state.preparedForms.has(owner)) {
      state.preparedForms.set(owner, nextPreparedFormOrder(state));
      state.questionOnlyForms.delete(owner);
    }
  layout(state);
  emit(state);
  if (previousTabId && previousTabId !== id)
    void flushPreparedFormsForTab(state, previousTabId);
}

export function closePage(
  state: BrowserState,
  id: string,
  options?: { scheduleIdleClose?: boolean },
): void {
  const page = state.pageMap.get(id);
  if (!page || state.closingTabs.has(id) || page.contents.isDestroyed()) {
    state.closingTabs.delete(id);
    return;
  }
  state.closingTabs.add(id);
  const idleTimer = state.automationIdleTimers.get(id);
  if (idleTimer) {
    clearTimeout(idleTimer);
    state.automationIdleTimers.delete(id);
  }
  state.automationIdleUntil.delete(id);
  clearFocusReleaseTimer(state, id);
  state.focusEmulationDesired.delete(id);
  state.automationCommands.delete(id);
  state.focusedAutomationCommands.delete(id);
  state.pageKnownActive.delete(id);
  state.pageLifecycleEpoch.delete(id);
  state.tabLifecycle.forget(page.contents.id);
  state.applicationHandoffs.delete(id);
  state.tabAttentions.delete(id);
  if (state.attentionTabId === id) {
    state.attention = null;
    state.attentionTabId = null;
  }
  if (state.unboundSendNotice?.tabId === id) state.unboundSendNotice = null;
  if (page.host) {
    const host = page.host;
    page.host = null;
    if (!host.isDestroyed()) {
      try {
        page.view?.setVisible?.(false);
      } catch {
        /* Native view may already be torn down. */
      }
      page.lastVisible = false;
      try {
        host.contentView.removeChildView(page.view);
      } catch {
        /* Native view or host may already be torn down. */
      }
    }
  }
  try {
    page.contents.stop?.();
  } catch {
    /* Best-effort stop before close. */
  }
  try {
    page.contents.endFrameSubscription?.();
  } catch {
    /* Best-effort frame subscription teardown before close. */
  }
  if (page.contents.debugger?.isAttached?.()) {
    try {
      page.contents.debugger.detach();
    } catch {
      /* Best-effort detach before close. */
    }
  }
  try {
    page.contents.close({ waitForBeforeUnload: false });
  } catch {
    /* Contents may already have been destroyed natively. */
  }
  if (options?.scheduleIdleClose !== false) {
    scheduleIdleAutomationClose(state);
  }
}

/**
 * Automation asked to close a tab. A tab the person holds or a parked tab
 * is never closed under them: it is taken away from automation instead,
 * which is all the run needed.
 */
export function closePageForAutomation(state: BrowserState, id: string): void {
  if (
    state.heldTabs.has(id) ||
    parkedFlowTabs(state).has(id) ||
    state.personTabs.has(id)
  ) {
    state.bridge?.releasePage(id);
    return;
  }
  closePage(state, id);
}
