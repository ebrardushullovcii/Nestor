import { waitingFormsOverBudget } from "../application-forms/waiting-form-memory";
import type { BrowserState } from "../embedded-browser-state";
import { emit } from "../window/published-state";
import { clearIdleAutomationCloseTimer } from "../automation/idle-close";
import { MAX_TOTAL_TABS, openTabCount, hasTabCapacity } from "./tab-counts";
import {
  activeWaitingHeadroom,
  nextPreparedFormOrder,
  waitingFormsBeyond,
} from "../application-forms/waiting-forms";
import { closeIdleFinishedTabs } from "../page-lifecycle/close-page";
import {
  MEMORY_SAMPLE_INTERVAL_MS,
  reduceWaitingFormMemory,
  runReduceWaitingFormMemory,
} from "../application-forms/waiting-memory";
import {
  hasWaitingFormTabs,
  getWaitingFormMemory,
} from "../waiting-memory/read-memory";

/** How many waiting pages stay live: the Speed setting's level or custom count. */
export function setLiveWaitingPageLimit(
  state: BrowserState,
  limit: number,
): void {
  state.liveWaitingLimit = Math.max(0, Math.floor(limit));
  void reduceWaitingFormMemory(state).catch(() => undefined);
}

export function markPreparedForm(
  state: BrowserState,
  owner: string,
  options: { questionOnly?: boolean } = {},
): boolean {
  const tabs = state.ownedTabs.get(owner);
  if (!tabs?.size) return false;
  clearIdleAutomationCloseTimer(state);
  state.preparedForms.set(owner, nextPreparedFormOrder(state));
  state.preparedFormMarkedAt.set(owner, Date.now());
  if (options.questionOnly) state.questionOnlyForms.add(owner);
  else state.questionOnlyForms.delete(owner);
  for (const id of tabs) {
    state.finishedTabs.delete(id);
    const page = state.pageMap.get(id);
    if (!page || page.contents.isDestroyed()) continue;
    for (const frame of page.contents.mainFrame.framesInSubtree)
      void frame
        .executeJavaScript(
          "window.__nestorNativePreparedApplication = true",
          false,
        )
        .catch(() => undefined);
  }
  const label = state.discardedFormLabels.get(owner);
  if (label) {
    for (const id of tabs) {
      const page = state.pageMap.get(id);
      if (page && !page.contents.isDestroyed())
        state.applicationTabLabels.set(id, {
          ...label,
          url: page.contents.getURL(),
        });
    }
    state.discardedFormLabels.delete(owner);
    emit(state);
  }
  state.deferredReclaims.delete(tabs);
  state.reclaimedTabs.delete(tabs);
  // One more live page than the limit closes the oldest that has settled.
  // While active automation runs, keep a small burst buffer so short waves
  // do not contend on exact refill checks, while capping longer batches so
  // excess waiting tabs never pile up into memory spikes. A question-only
  // form is past the limit as soon as it settles.
  const activeCap =
    state.operations.size === 0
      ? state.liveWaitingLimit
      : state.liveWaitingLimit + activeWaitingHeadroom(state);
  if (waitingFormsBeyond(state, activeCap).size > 0)
    void runReduceWaitingFormMemory(state, false, {
      deferExcessWhileActive: true,
    }).catch(() => undefined);
  return true;
}

export function hasAutomationTabCapacity(
  state: BrowserState,
  reservedTabs = 0,
): boolean {
  const nearTabLimit = openTabCount(state) + reservedTabs >= MAX_TOTAL_TABS - 2;
  const activeWaitingOverflow =
    waitingFormsBeyond(
      state,
      state.liveWaitingLimit + activeWaitingHeadroom(state),
    ).size > 0;
  if (
    nearTabLimit ||
    activeWaitingOverflow ||
    (hasWaitingFormTabs(state) &&
      (state.lastMemorySampleAt === 0 ||
        Date.now() - state.lastMemorySampleAt > MEMORY_SAMPLE_INTERVAL_MS))
  ) {
    if (nearTabLimit || activeWaitingOverflow) {
      void runReduceWaitingFormMemory(state, false, {
        deferExcessWhileActive: true,
      }).catch(() => undefined);
    } else {
      const memory = getWaitingFormMemory(state);
      state.lastMemorySampleAt = Date.now();
      if (waitingFormsOverBudget(memory))
        void runReduceWaitingFormMemory(state, false, {
          deferExcessWhileActive: true,
        }).catch(() => undefined);
    }
  }
  // Finished search tabs give way before a search waits for a free tab;
  // they close asynchronously, so the room shows at the next check.
  if (!hasTabCapacity(state, reservedTabs))
    closeIdleFinishedTabs(state, { keepActive: false });
  return hasTabCapacity(state, reservedTabs);
}
