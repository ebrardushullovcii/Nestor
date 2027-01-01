import type { BrowserState } from "../embedded-browser-state";
import { scheduleIdleAutomationClose } from "../automation/idle-close";
import {
  isTabHeldByPerson,
  ownerHasSendEvidence,
  getApplicationTabIds,
} from "./tab-facts";
import {
  OPEN_PREPARE_ONLY_GUARD_FOR_PERSON,
  openTabForPerson,
  closeTabForAutomation,
} from "./tab-handover";
import {
  clearPreparedFormSyncTimer,
  schedulePreparedFormSyncForTab,
} from "../application-forms/prepared-form-saves";
import { closePageForAutomation } from "../page-lifecycle/close-page";
import { getOpenBrowser } from "../connection";

export async function ensureApplicationPageOpenForPerson(
  state: BrowserState,
  owner: string,
): Promise<boolean> {
  const tabs = getApplicationTabIds(state, owner);
  if (!tabs.length || !tabs.some((id) => isTabHeldByPerson(state, id)))
    return false;
  await Promise.all(
    tabs.map(async (tabId) => {
      const page = state.pageMap.get(tabId);
      if (!page || page.contents.isDestroyed()) return;
      await Promise.all(
        page.contents.mainFrame.framesInSubtree.map((frame) =>
          frame
            .executeJavaScript(OPEN_PREPARE_ONLY_GUARD_FOR_PERSON, false)
            .catch(() => undefined),
        ),
      );
    }),
  );
  return getApplicationTabIds(state, owner).length > 0;
}

/** Restore the person's handoff if the subsequent exact-page transfer fails. */
export async function reclaimOwnedTabs(
  state: BrowserState,
  owner: string,
): Promise<() => void> {
  const tabs = state.ownedTabs.get(owner);
  if (!tabs) return () => {};
  clearPreparedFormSyncTimer(state, owner);
  const previous = [...tabs].map((id) => ({
    id,
    held: state.heldTabs.get(id),
    parked: state.parkedTabs.has(id),
    attention: state.parkedTabs.get(id),
    tabAttention: state.tabAttentions.get(id),
    person: state.personTabs.has(id),
    input: state.personInputTabs.has(id),
    inputAt: state.personInputAt.get(id),
  }));
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    for (const before of previous) {
      const page = state.pageMap.get(before.id);
      if (
        !state.ownedTabs.get(owner)?.has(before.id) ||
        !page ||
        page.contents.isDestroyed()
      )
        continue;
      if (before.held && !state.heldTabs.has(before.id))
        state.heldTabs.set(before.id, before.held);
      if (before.parked && !state.parkedTabs.has(before.id))
        state.parkedTabs.set(before.id, before.attention ?? null);
      if (before.tabAttention && !state.tabAttentions.has(before.id))
        state.tabAttentions.set(before.id, before.tabAttention);
      if (before.person) state.personTabs.add(before.id);
      if (before.input) state.personInputTabs.add(before.id);
      if (before.inputAt !== undefined && !state.personInputAt.has(before.id))
        state.personInputAt.set(before.id, before.inputAt);
      if (before.held || before.parked || before.person || before.input) {
        state.bridge?.releasePage(before.id);
        openTabForPerson(state, before.id);
      }
    }
  };
  for (const id of tabs) {
    state.heldTabs.delete(id);
    state.parkedTabs.delete(id);
    state.tabAttentions.delete(id);
    state.personTabs.delete(id);
  }
  try {
    await getOpenBrowser(state);
    if (ownerHasSendEvidence(state, owner)) {
      restore();
      return restore;
    }
    for (const id of tabs) {
      const page = state.pageMap.get(id);
      await closeTabForAutomation(state, id, true);
      if (ownerHasSendEvidence(state, owner)) {
        restore();
        return restore;
      }
      if (page && state.bridge) await state.bridge.reclaimPage(page);
    }
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}

/** Called synchronously after the last send-evidence check and ownership move. */
export function completeOwnedTabReclaim(
  state: BrowserState,
  owner: string,
): void {
  clearPreparedFormSyncTimer(state, owner);
  for (const id of state.ownedTabs.get(owner) ?? []) {
    if (state.personSendPressedAt.has(id) || state.sentTabs.has(id)) continue;
    state.personInputTabs.delete(id);
    state.personInputAt.delete(id);
  }
}

export function transferOwnedTabs(
  state: BrowserState,
  previousKey: string,
  nextKey: string,
): void {
  if (previousKey === nextKey) return;
  clearPreparedFormSyncTimer(state, previousKey);
  const tabs = state.ownedTabs.get(previousKey);
  if (!tabs) return;
  const next = state.ownedTabs.get(nextKey) ?? new Set<string>();
  for (const id of tabs) next.add(id);
  state.ownedTabs.set(nextKey, next);
  state.ownedTabs.delete(previousKey);
  state.preparedForms.delete(previousKey);
  state.preparedFormMarkedAt.delete(previousKey);
  state.questionOnlyForms.delete(previousKey);
  const priorLabel = state.discardedFormLabels.get(previousKey);
  if (priorLabel) {
    if (!state.discardedFormLabels.has(nextKey))
      state.discardedFormLabels.set(nextKey, priorLabel);
    state.discardedFormLabels.delete(previousKey);
  }
  for (const id of next) schedulePreparedFormSyncForTab(state, id);
}

/**
 * Releasing work preserves a person's takeover. A completed application
 * closes all its own tabs, including the one the person used to send it.
 */
export function releaseOwnedTabs(
  state: BrowserState,
  owner: string,
  options: { finished?: boolean } = {},
): void {
  clearPreparedFormSyncTimer(state, owner);
  const tabs = state.ownedTabs.get(owner);
  state.ownedTabs.delete(owner);
  state.preparedForms.delete(owner);
  state.preparedFormMarkedAt.delete(owner);
  state.questionOnlyForms.delete(owner);
  state.discardedFormLabels.delete(owner);
  for (const id of tabs ?? []) {
    if (options.finished) {
      state.heldTabs.delete(id);
      state.parkedTabs.delete(id);
      state.personTabs.delete(id);
      state.personInputTabs.delete(id);
      state.personInputAt.delete(id);
      state.personSendPressedAt.delete(id);
      state.personSendContext.delete(id);
      state.lentTabs.delete(id);
      state.applicationHandoffs.delete(id);
      state.tabAttentions.delete(id);
      if (state.attentionTabId === id) {
        state.attention = null;
        state.attentionTabId = null;
      }
    }
    if (!options.finished && state.personInputTabs.has(id)) {
      state.personTabs.add(id);
      state.bridge?.releasePage(id);
    } else state.releasedOwnedTabs.add(id);
  }
  closeReleasedOwnedTabs(state);
  scheduleIdleAutomationClose(state);
}

export function closeReleasedOwnedTabs(state: BrowserState): void {
  for (const id of state.releasedOwnedTabs) {
    if ([...state.operationClaims.values()].some((claim) => claim.tabs.has(id)))
      continue;
    closePageForAutomation(state, id);
    state.releasedOwnedTabs.delete(id);
  }
}
