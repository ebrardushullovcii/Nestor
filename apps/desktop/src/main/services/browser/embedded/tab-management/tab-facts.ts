import type { BrowserState } from "../embedded-browser-state";
import { visibleAttention } from "../window/published-state";

export function isTabHeldByPerson(state: BrowserState, tabId: string): boolean {
  return (
    !state.lentTabs.has(tabId) &&
    (state.heldTabs.has(tabId) ||
      state.parkedTabs.has(tabId) ||
      state.personTabs.has(tabId) ||
      state.personInputTabs.has(tabId))
  );
}

export function isApplicationPageHeldByPerson(
  state: BrowserState,
  owner: string,
): boolean {
  const tabs = getApplicationTabIds(state, owner);
  return tabs.length > 0 && tabs.some((id) => isTabHeldByPerson(state, id));
}

export function ownerHasSendEvidence(
  state: BrowserState,
  owner: string,
): boolean {
  return [...(state.ownedTabs.get(owner) ?? [])].some(
    (id) => state.personSendPressedAt.has(id) || state.sentTabs.has(id),
  );
}

export function parkedFlowTabs(
  state: BrowserState,
  roots: Iterable<string> = state.parkedTabs.keys(),
): Set<string> {
  const tabs = new Set(roots);
  if (!tabs.size) return tabs;
  // Popups follow their openers in creation order. Keep descendants of
  // the handoff and its return path, without also keeping sibling listings.
  for (const page of state.pageMap.values())
    if (page.openerId && tabs.has(page.openerId)) tabs.add(page.id);
  for (const id of tabs) {
    const opener = state.pageMap.get(id)?.openerId;
    if (opener) tabs.add(opener);
  }
  return tabs;
}

export function getApplicationTabIds(
  state: BrowserState,
  owner: string,
): string[] {
  return [...(state.ownedTabs.get(owner) ?? [])].filter((id) => {
    const page = state.pageMap.get(id);
    return page && !page.contents.isDestroyed();
  });
}

export function isApplicationTab(state: BrowserState, tabId: string): boolean {
  return [...state.ownedTabs].some(
    ([owner, tabs]) =>
      /^application_\d+_attempt_\d+$/u.test(owner) && tabs.has(tabId),
  );
}

export function hasRetainedPages(state: BrowserState): boolean {
  // A detached automation Page can be gone while its native form is
  // still waiting. Only the form reclaimer can verify that it can close.
  return (
    visibleAttention(state) !== null ||
    state.tabAttentions.size > 0 ||
    state.parkedTabs.size > 0 ||
    state.personTabs.size > 0 ||
    state.applicationHandoffs.size > 0 ||
    state.preparedForms.size > 0
  );
}
