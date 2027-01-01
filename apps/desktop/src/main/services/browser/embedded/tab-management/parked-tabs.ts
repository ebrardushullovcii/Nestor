import type { DesktopBrowserAttention } from "@nestor/contracts";
import type { BrowserState } from "../embedded-browser-state";
import { emit } from "../window/published-state";
import { clearIdleAutomationCloseTimer } from "../automation/idle-close";
import {
  ownerHasSendEvidence,
  getApplicationTabIds,
  isApplicationTab,
  parkedFlowTabs,
} from "./tab-facts";
import { openTabForPerson } from "./tab-handover";
import { requestAttention } from "../window/attention";
import { selectPage, closePage } from "../page-lifecycle/close-page";
import { setPresentation } from "../window/presentation";
import { createPage } from "../page-lifecycle/create-page";
import { reclaimOwnedTabs } from "./tab-ownership";

/**
 * Parks one tab for the person (a sign-in or a check a search stopped
 * on). Each parked tab keeps its own banner, so a second hand-off never
 * replaces the first, and the tab is hidden from automation until it is
 * handed back or closed.
 */
export function parkTab(
  state: BrowserState,
  tabId: string,
  attention: DesktopBrowserAttention,
): void {
  clearIdleAutomationCloseTimer(state);
  if (!state.pageMap.has(tabId)) {
    requestAttention(state, attention, tabId);
    return;
  }
  state.parkedTabs.set(tabId, attention);
  state.bridge?.releasePage(tabId);
  openTabForPerson(state, tabId);
  emit(state);
}

/**
 * Opens a parked step's page again when its tab is gone (the app
 * restarted, or the tab was closed): a new tab at the parked address,
 * parked for the person like the original. It takes the old tab's id when
 * given, so the request that saved that id stays bound to it: the sign-in
 * watcher, the step check and Cancel all find this tab.
 */
export function reopenParkedTab(
  state: BrowserState,
  url: string,
  tabId: string | null,
  attention: DesktopBrowserAttention,
): string {
  clearIdleAutomationCloseTimer(state);
  if (
    tabId &&
    (!attention.handoff?.source ||
      sourceHandoffTab(state, attention.handoff.id) === tabId) &&
    showTab(state, tabId)
  )
    return tabId;
  const page = createPage(state, url, {
    beforeAnnounce: (id) => state.parkedTabs.set(id, attention),
    ...(tabId ? { fixedId: tabId } : {}),
  });
  state.bridge?.releasePage(page.id);
  showTab(state, page.id);
  return page.id;
}

export function isTabParked(state: BrowserState, tabId: string): boolean {
  return state.parkedTabs.has(tabId);
}

export function sourceHandoffTab(
  state: BrowserState,
  taskId: number,
): string | null {
  for (const [id, notice] of state.parkedTabs) {
    if (
      notice?.handoff?.source &&
      notice.handoff.id === taskId &&
      state.pageMap.get(id)?.contents.isDestroyed() === false
    )
      return id;
  }
  return null;
}

/** A person finished a reopened step. Bind that exact tab to the new
 * attempt before Playwright reconnects, even after a cross-site redirect. */
export async function claimApplicationHandoff(
  state: BrowserState,
  tabId: string,
  taskId: number,
  owner: string,
): Promise<boolean> {
  const page = state.pageMap.get(tabId);
  if (!page || page.contents.isDestroyed()) return false;
  const bound = state.parkedTabs.get(tabId)?.handoff;
  if (
    bound?.id !== taskId ||
    bound.source ||
    isApplicationTab(state, tabId) ||
    getApplicationTabIds(state, owner).length
  ) {
    throw new Error(
      "The application tab changed. Open this step again from Needs you.",
    );
  }
  const owned = new Set([tabId]);
  // Reclaim temporarily removes the park before reconnecting. A cleanup
  // running during that await must never close the solved page.
  state.finishedTabs.delete(tabId);
  state.ownedTabs.set(owner, owned);
  try {
    const restore = await reclaimOwnedTabs(state, owner);
    if (ownerHasSendEvidence(state, owner)) {
      restore();
      throw new Error(
        "The application may already have been sent. Check its status in Applications.",
      );
    }
    if (state.pageMap.get(tabId) !== page || page.contents.isDestroyed()) {
      if (state.ownedTabs.get(owner) === owned) state.ownedTabs.delete(owner);
      return false;
    }
    return true;
  } catch (error) {
    if (state.ownedTabs.get(owner) === owned) state.ownedTabs.delete(owner);
    throw error;
  }
}

/** Shows one tab to the person (a parked tab opened from Needs you). */
export function showTab(state: BrowserState, tabId: string): boolean {
  if (!state.pageMap.has(tabId)) return false;
  clearIdleAutomationCloseTimer(state);
  state.closed = false;
  setPresentation(state, "peek");
  selectPage(state, tabId);
  return true;
}

/**
 * Close one workflow handoff tab without taking control or aborting any
 * automation that owns another tab in the shared browser host.
 */
export function closeParkedTab(state: BrowserState, id: string): void {
  // The next attempt may already have adopted the solved page.
  if (!state.parkedTabs.has(id)) return;
  if (state.parkedTabs.get(id)?.handoff?.source) {
    // A terminal release must not move a solved popup's task back to its
    // opener. Release the associated finished pages even after user input.
    state.parkedTabs.set(id, null);
    const otherFlows = parkedFlowTabs(
      state,
      [...state.parkedTabs.keys()].filter((other) => other !== id),
    );
    for (const related of parkedFlowTabs(state, [id])) {
      if (
        related !== id &&
        state.finishedTabs.has(related) &&
        !otherFlows.has(related) &&
        !isApplicationTab(state, related) &&
        !state.personTabs.has(related) &&
        !state.heldTabs.has(related) &&
        !state.lentTabs.has(related) &&
        ![...state.operationClaims.values()].some((claim) =>
          claim.tabs.has(related),
        )
      )
        closePage(state, related);
    }
  }
  closePage(state, id);
}
