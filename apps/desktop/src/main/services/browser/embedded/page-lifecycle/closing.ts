import type { BrowserWindow } from "electron";
import type { BrowserState } from "../embedded-browser-state";
import { isPausedForPerson, emit } from "../window/published-state";
import { clearIdleAutomationCloseTimer } from "../automation/idle-close";
import { hasRetainedPages } from "../tab-management/tab-facts";
import {
  disconnectAutomation,
  abortOperations,
} from "../automation/stop-automation";
import { flushAllPersonHeldPreparedForms } from "../application-forms/prepared-form-saves";
import { layout } from "../window/page-placement";
import { closePage } from "./close-page";
import { setPresentation } from "../window/presentation";
import { clearMemoryCleanupContinuation } from "../application-forms/waiting-memory";

export function attachWindow(state: BrowserState, window: BrowserWindow): void {
  if (state.window === window) return;
  state.window = window;
  window.on("focus", () => layout(state));
  window.on("blur", () => layout(state));
  window.on("resize", () => layout(state));
  window.on("show", () => layout(state));
  window.on("restore", () => layout(state));
  window.on("closed", () => {
    if (state.window !== window) return;
    state.window = null;
    void close(state, "window_closed");
  });
}

/** Close from the browser menu: everything the browser runs stops. */
async function stopEverythingForClose(state: BrowserState): Promise<void> {
  if (state.handoverPromise) return state.handoverPromise;
  // Closing a personal browsing session (for example after signing in)
  // has no run to stop. Preserve any earlier Stop until a deliberate start.
  if (state.operations.size > 0) state.closedByPerson = true;
  abortOperations(
    state,
    "Stopped because you closed the Job Finder browser. Press Try again when you are ready.",
  );
  const handover = Promise.resolve().finally(() => {
    state.handoverPromise = null;
    emit(state);
  });
  state.handoverPromise = handover;
  emit(state);
  return handover;
}

function hasActiveAutomationResources(state: BrowserState): boolean {
  return (
    state.pageMap.size > 0 ||
    state.bridge !== null ||
    state.connection !== null ||
    state.backstage !== null ||
    state.browserSession !== null
  );
}

export function canIdleCloseAutomationSession(state: BrowserState): boolean {
  return (
    state.operations.size === 0 &&
    !state.closing &&
    !state.closed &&
    hasActiveAutomationResources(state) &&
    !isPausedForPerson(state) &&
    !hasRetainedPages(state) &&
    !state.memoryCleanup &&
    (state.presentation === "minimized" || !state.viewport?.visible)
  );
}

export async function releaseAutomationSession(
  state: BrowserState,
): Promise<void> {
  // Workflow finally-blocks must not close a page handed to the user, nor
  // wait on Close while Close is waiting for those same workflows to settle.
  if (isPausedForPerson(state) || state.closing) return;
  // Another run (a search finishing seconds after an apply started) still
  // owns this browser; closing it now would abort that run as if the
  // person had stepped in. The last run to finish releases the browser.
  if (state.operations.size > 0) return;
  // A run that ends while the user is watching leaves its pages on screen,
  // and a run that stopped because it needs the user (sign-in, a challenge)
  // keeps the page it stopped on. Both are released on Close, or when the
  // panel is minimized with nothing left for the user to do.
  if (
    hasRetainedPages(state) ||
    (state.presentation !== "minimized" && state.viewport?.visible)
  ) {
    state.releasePending = true;
    emit(state);
    return;
  }
  await close(state, "idle");
}

export async function close(
  state: BrowserState,
  reason: "idle" | "requested" | "window_closed",
): Promise<void> {
  if (state.closePromise) {
    const pending = state.closePromise;
    if (reason === "requested") await stopEverythingForClose(state);
    return pending;
  }
  // A run can already be connecting before it has opened or claimed a tab.
  // Closing the last tab in that gap only hides the panel.
  if (reason === "idle" && state.operations.size > 0) return;
  state.closing = true;
  state.automationPageStagger.cancelPending();
  clearMemoryCleanupContinuation(state);
  clearIdleAutomationCloseTimer(state);
  state.memoryCleanupPending = false;
  state.memoryCleanupWaitingForCapacity = false;
  state.releasePending = false;
  const handover =
    reason === "requested" ? stopEverythingForClose(state) : null;
  if (reason === "window_closed")
    abortOperations(state, "Stopped because the Nestor window closed.");
  else if (reason === "idle") disconnectAutomation(state);
  for (const timer of state.automationIdleTimers.values()) clearTimeout(timer);
  state.automationIdleTimers.clear();
  state.automationIdleUntil.clear();
  for (const timer of state.focusReleaseTimers.values()) clearTimeout(timer);
  state.focusReleaseTimers.clear();
  state.focusReleaseUntil.clear();
  state.focusEmulationDesired.clear();
  state.pageKnownActive.clear();
  state.pageLifecycleEpoch.clear();
  setPresentation(state, "minimized");
  layout(state);
  emit(state);
  const closing = (async () => {
    try {
      await flushAllPersonHeldPreparedForms(state);
    } finally {
      state.applicationTabsClosed?.(null);
    }
    for (const id of [...state.pageMap.keys()]) {
      state.agentPresses.forget(id);
      closePage(state, id, { scheduleIdleClose: false });
    }
    state.pageMap.clear();
    state.tabLifecycle.clear();
    state.activeTabId = null;
    state.automationPlaceholderTabId = null;
    if (state.backstage && !state.backstage.isDestroyed())
      state.backstage.destroy();
    state.backstage = null;
    state.backstageUntilFocus = false;
    if (state.browserSession) {
      await state.browserSession.cookies.flushStore();
      // Workers must not outlive Close; cookies and site sign-in storage remain.
      await state.browserSession.clearStorageData({
        storages: ["serviceworkers", "cachestorage"],
      });
      await state.browserSession.closeAllConnections();
    }
  })().finally(() => {
    state.closed = true;
    state.closing = false;
    state.attention = null;
    state.attentionTabId = null;
    state.unboundSendNotice = null;
    state.lastMemorySampleAt = 0;
    state.automationPageStagger.reset();
    state.automationCommands.clear();
    state.focusedAutomationCommands.clear();
    state.applicationTabLabels.clear();
    state.applicationHandoffs.clear();
    state.tabAttentions.clear();
    state.finishedTabs.clear();
    state.parkedTabs.clear();
    state.heldTabs.clear();
    state.personTabs.clear();
    state.personInputTabs.clear();
    state.personInputAt.clear();
    state.personSendPressedAt.clear();
    state.personSendContext.clear();
    state.sentTabs.clear();
    state.lentTabs.clear();
    state.ownedTabs.clear();
    state.preparedForms.clear();
    state.preparedFormMarkedAt.clear();
    state.questionOnlyForms.clear();
    for (const timer of state.preparedFormSyncTimers.values())
      clearTimeout(timer);
    state.preparedFormSyncTimers.clear();
    state.preparedFormSyncPromises.clear();
    state.discardedFormLabels.clear();
    state.releasedOwnedTabs.clear();
    state.focusEmulationSync.clear();
    state.closingTabs.clear();
    state.tabLifecycle.clear();
    state.closePromise = null;
    emit(state);
  });
  state.closePromise = closing;
  if (handover) await handover;
  return closing;
}
