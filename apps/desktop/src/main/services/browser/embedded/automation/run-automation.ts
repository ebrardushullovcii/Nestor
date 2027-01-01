import { randomUUID } from "node:crypto";
import type { BrowserState } from "../embedded-browser-state";
import { scheduleCoalescedEmit, emit } from "../window/published-state";
import {
  clearIdleAutomationCloseTimer,
  scheduleIdleAutomationClose,
} from "./idle-close";
import { MAX_TOTAL_TABS, openTabCount } from "../tab-management/tab-counts";
import { flushFocusRelease } from "../window/focus-emulation";
import { syncTabLifecycle } from "../tab-management/tab-sleep";
import {
  isBackstageOnlyState,
  layout,
  focusApp,
} from "../window/page-placement";
import {
  activeWaitingHeadroom,
  isReclaimDeferred,
  waitingFormsBeyond,
  canDiscardPreparedForm,
} from "../application-forms/waiting-forms";
import {
  markFinishedTabs,
  closeIdleFinishedTabs,
} from "../page-lifecycle/close-page";
import {
  MEMORY_SAMPLE_INTERVAL_MS,
  scheduleIdleMemoryCleanup,
  runReduceWaitingFormMemory,
} from "../application-forms/waiting-memory";
import { hasWaitingFormTabs } from "../waiting-memory/read-memory";
import { automationRefused } from "./pausing";
import { closeReleasedOwnedTabs } from "../tab-management/tab-ownership";

export interface AutomationRunOptions {
  /**
   * An opaque key for the work this run does (for an application, its
   * result id), reported back through `handback` if the person steps in.
   */
  owner?: string | null;
  /** Finished discovery pages can be closed by the person in one action. */
  cleanupOnFinish?: boolean;
  /** Identify a dedicated read of the site the person is signing in to. */
  discoverySite?: { id: number; label: string };
}

/** Reports the page a run works in, so a click there stops only that run. */
export type ClaimAutomationPage = (page: {
  evaluate: (fn: (token: string) => string, token: string) => Promise<unknown>;
}) => void;

/** The tabs a run has claimed so far, once every pending claim has landed. */
export type ClaimedAutomationTabs = () => Promise<string[]>;

export async function runAutomation<T>(
  state: BrowserState,
  label: string,
  signal: AbortSignal | undefined,
  work: (
    signal: AbortSignal,
    updateActivity: (label: string) => void,
    claimPage: ClaimAutomationPage,
    claimedTabs: ClaimedAutomationTabs,
  ) => Promise<T>,
  options: AutomationRunOptions = {},
): Promise<T> {
  // An idle cleanup that started first owns the session until it finishes
  // closing its connections. New work can connect as soon as it is done.
  clearIdleAutomationCloseTimer(state);
  while (state.closePromise && !state.activityPaused && !state.closedByPerson)
    await state.closePromise;
  if (automationRefused(state))
    throw new Error(
      state.closedByPerson && !state.activityPaused
        ? "You closed the Job Finder browser, so background work waits. Start the search or application again when you are ready."
        : "Browser activity is paused. Resume it from the browser toolbar.",
    );
  signal?.throwIfAborted();
  const controller = new AbortController();
  const combined = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal;
  state.operations.set(controller, label);
  clearIdleAutomationCloseTimer(state);
  if (state.memoryCleanupIdleTimer !== null) {
    clearTimeout(state.memoryCleanupIdleTimer);
    state.memoryCleanupIdleTimer = null;
  }
  const { discoverySite } = options;
  const claim = {
    id: randomUUID(),
    owner: options.owner ?? null,
    tabs: new Set<string>(),
    ...(discoverySite &&
    [...state.parkedTabs.values()].some(
      (notice) => notice?.handoff?.checkingSourceId === discoverySite.id,
    )
      ? { checkingSite: discoverySite.label }
      : {}),
  };
  state.operationClaims.set(controller, claim);
  const pendingClaims = new Set<Promise<void>>();
  const claimPage: ClaimAutomationPage = (page) => {
    const bridge = state.bridge;
    if (!bridge || !state.operations.has(controller)) return;
    const token = `nestor-claim-${randomUUID()}`;
    const landed = bridge
      .waitForToken(token, 5_000, combined)
      .then((tabId) => {
        if (tabId && state.operations.has(controller)) {
          claim.tabs.add(tabId);
          if (claim.owner) {
            const tabs = state.ownedTabs.get(claim.owner) ?? new Set<string>();
            tabs.add(tabId);
            state.ownedTabs.set(claim.owner, tabs);
          }
          state.finishedTabs.delete(tabId);
          state.tabAttentions.delete(tabId);
          if (claim.checkingSite) emit(state);
          const claimedPage = state.pageMap.get(tabId);
          if (claimedPage)
            void state.tabLifecycle
              .setFrozen(claimedPage.contents, false)
              .catch(() => undefined);
        }
      })
      .catch(() => undefined)
      .finally(() => pendingClaims.delete(landed));
    pendingClaims.add(landed);
    void page.evaluate((value) => value, token).catch(() => undefined);
  };
  const claimedTabs: ClaimedAutomationTabs = async () => {
    await Promise.all([...pendingClaims]);
    return [...claim.tabs];
  };
  const wasClosed = state.closed;
  const hadAttention =
    state.attention !== null || state.attentionTabId !== null;
  state.attention = null;
  state.attentionTabId = null;
  state.closed = false;
  state.releasePending = false;
  focusApp(state);
  if (state.pageMap.size > 0 && (wasClosed || !isBackstageOnlyState(state))) {
    layout(state);
  }
  if (
    wasClosed ||
    hadAttention ||
    state.operations.size === 1 ||
    state.presentation !== "minimized"
  ) {
    emit(state);
  } else {
    scheduleCoalescedEmit(state);
  }
  const updateActivity = (nextLabel: string): void => {
    if (!state.operations.has(controller)) return;
    const clipped = nextLabel.slice(0, 200);
    if (state.operations.get(controller) === clipped) return;
    state.operations.set(controller, clipped);
    if (state.presentation === "minimized") {
      scheduleCoalescedEmit(state);
    } else {
      emit(state);
    }
  };
  try {
    // Focus emulation is scoped per page and command in noteAutomationCommand,
    // so starting a run must not wait on unrelated tabs (e.g. a held navigation).
    combined.throwIfAborted();
    return await work(combined, updateActivity, claimPage, claimedTabs);
  } catch (error) {
    combined.throwIfAborted();
    throw error;
  } finally {
    if (options.cleanupOnFinish) markFinishedTabs(state, await claimedTabs());
    state.operations.delete(controller);
    state.operationClaims.delete(controller);
    // Finished tabs can only close after this operation releases its claim.
    // Also retry tabs marked finished by the work before it returned.
    closeIdleFinishedTabs(state, { keepActive: true });
    closeReleasedOwnedTabs(state);
    for (const page of state.pageMap.values()) {
      syncTabLifecycle(state, page);
    }
    if (state.operations.size > 0) {
      if (
        openTabCount(state) >= MAX_TOTAL_TABS - 2 ||
        waitingFormsBeyond(
          state,
          state.liveWaitingLimit + activeWaitingHeadroom(state),
        ).size > 0 ||
        (hasWaitingFormTabs(state) &&
          (state.lastMemorySampleAt === 0 ||
            Date.now() - state.lastMemorySampleAt > MEMORY_SAMPLE_INTERVAL_MS))
      )
        void runReduceWaitingFormMemory(state, false, {
          deferExcessWhileActive: true,
        }).catch(() => undefined);
    } else {
      const hasDiscardableQuestionOnly = [...state.questionOnlyForms].some(
        (owner) =>
          canDiscardPreparedForm(state, owner) &&
          !isReclaimDeferred(state, owner),
      );
      if (
        openTabCount(state) >= MAX_TOTAL_TABS - 2 ||
        hasDiscardableQuestionOnly
      )
        void runReduceWaitingFormMemory(state, false, {
          deferExcessWhileActive: true,
        }).catch(() => undefined);
      else if (
        waitingFormsBeyond(state, state.liveWaitingLimit).size > 0 ||
        hasWaitingFormTabs(state)
      )
        scheduleIdleMemoryCleanup(state);
      for (const id of [...state.focusReleaseTimers.keys()]) {
        void flushFocusRelease(state, id).catch(() => undefined);
      }
      void state.bridge?.syncFocusEmulation().catch(() => undefined);
      scheduleIdleAutomationClose(state);
    }
    if (state.operations.size === 0 || state.presentation !== "minimized") {
      emit(state);
    } else {
      scheduleCoalescedEmit(state);
    }
  }
}
