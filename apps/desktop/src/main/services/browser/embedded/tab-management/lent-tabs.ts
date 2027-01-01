import type { BrowserState } from "../embedded-browser-state";
import { emit } from "../window/published-state";
import { clearIdleAutomationCloseTimer } from "../automation/idle-close";
import { openTabForPerson, closeTabForAutomation } from "./tab-handover";

/**
 * Lends one tab to the assistant (ADR 0038). A tab another run is working
 * in is refused; a tab the person opened becomes reachable by automation
 * for the length of the loan only.
 */
export async function lendTab(
  state: BrowserState,
  tabId: string,
): Promise<void> {
  clearIdleAutomationCloseTimer(state);
  const page = state.pageMap.get(tabId);
  if (!page || page.contents.isDestroyed())
    throw new Error("That browser tab is closed.");
  if (state.lentTabs.has(tabId))
    throw new Error(
      "The assistant is already working in this tab. Wait for the turn to finish.",
    );
  const busy = [...state.operationClaims.values()].some(
    (claim) =>
      claim.tabs.has(tabId) && !(claim.owner ?? "").startsWith("assistant:"),
  );
  if (busy)
    throw new Error(
      "A search or an application is working in that tab. Use another tab or wait for it to finish.",
    );
  await closeTabForAutomation(state, tabId);
  state.lentTabs.add(tabId);
  if (state.bridge) await state.bridge.reclaimPage(page);
}

/** Ends a loan; a tab that belongs to the person leaves automation again. */
export function endLoan(state: BrowserState, tabId: string): void {
  if (!state.lentTabs.delete(tabId)) return;
  if (
    state.heldTabs.has(tabId) ||
    state.parkedTabs.has(tabId) ||
    state.personTabs.has(tabId)
  ) {
    state.bridge?.releasePage(tabId);
    openTabForPerson(state, tabId);
  }
}

export function isApplicationPageLent(
  state: BrowserState,
  owner: string,
): boolean {
  return [...(state.ownedTabs.get(owner) ?? [])].some((tabId) =>
    state.lentTabs.has(tabId),
  );
}

export function isTabLent(state: BrowserState, tabId: string): boolean {
  return state.lentTabs.has(tabId);
}

/** Stops the assistant work in a lent tab and ends the loan. */
export function revokeLoan(
  state: BrowserState,
  tabId: string,
  reason: string,
): void {
  for (const [controller, claim] of state.operationClaims) {
    if (claim.tabs.has(tabId) && (claim.owner ?? "").startsWith("assistant:"))
      controller.abort(new DOMException(reason, "AbortError"));
  }
  endLoan(state, tabId);
  emit(state);
}
