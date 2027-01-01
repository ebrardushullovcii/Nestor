import {
  APPLY_PAGE_SELECTORS,
  collectApplyDocumentSnapshot,
} from "@nestor/browser-runtime/apply-page";
import type { RawApplyPage } from "@nestor/contracts";
import type { BrowserState } from "../embedded-browser-state";
import { getApplicationTabIds } from "../tab-management/tab-facts";
import { readTab } from "../tab-management/read-tab";
import { showTab } from "../tab-management/parked-tabs";

export async function readApplicationPageWithPerson(
  state: BrowserState,
  owner: string,
): Promise<RawApplyPage | null> {
  const tabs = [...(state.ownedTabs.get(owner) ?? [])].filter((id) =>
    state.personInputTabs.has(id),
  );
  if (tabs.length !== 1) return null;
  const context = state.personSendContext.get(tabs[0]!);
  // The person can detach CDP while signing in. Read the exact owned native
  // page with the same DOM collector, including checked challenge controls.
  const read = await readTab<Omit<RawApplyPage, "stepLabel" | "openedTabs">>(
    state,
    tabs[0]!,
    `(() => {
        const selector = ${JSON.stringify(Object.values(APPLY_PAGE_SELECTORS).join(", "))};
        const elements = [];
        const collect = (root) => {
          elements.push(...root.querySelectorAll(selector));
          for (const element of root.querySelectorAll('*'))
            if (element.shadowRoot) collect(element.shadowRoot);
        };
        collect(document);
        return (${collectApplyDocumentSnapshot.toString()})(elements, ${JSON.stringify(APPLY_PAGE_SELECTORS)},true);
      })()`,
    context?.frameTreeNodeId,
  );
  if (!read) return null;
  // Only the native input-gated observation establishes a person's send.
  // A page script or an intermediate form can write the raw guard timestamp.
  const snapshot = { ...read.value };
  delete snapshot.sendPressedAt;
  delete snapshot.sendConfirmationBefore;
  delete snapshot.sendOrigin;
  const pressedAt = state.personSendPressedAt.get(tabs[0]!) ?? 0;
  return {
    ...snapshot,
    url: read.url,
    stepLabel: null,
    openedTabs: [],
    ...(pressedAt
      ? {
          sendPressedAt: new Date(pressedAt).toISOString(),
          ...(context?.confirmationBefore
            ? { sendConfirmationBefore: context.confirmationBefore }
            : {}),
          ...(context?.origin ? { sendOrigin: context.origin } : {}),
        }
      : {}),
  };
}

export function applicationPageWithPerson(
  state: BrowserState,
  owner: string,
): boolean {
  return [...(state.ownedTabs.get(owner) ?? [])].some((id) =>
    state.personInputTabs.has(id),
  );
}

export function retainedApplicationTab(
  state: BrowserState,
  owner: string,
): string | undefined {
  const tabs = getApplicationTabIds(state, owner);
  const hasAttention = (id: string) =>
    state.applicationHandoffs.has(id) || state.tabAttentions.has(id);
  if (state.activeTabId && tabs.includes(state.activeTabId)) {
    if (hasAttention(state.activeTabId) || !tabs.some(hasAttention))
      return state.activeTabId;
  }
  const attentionTab = tabs.findLast(hasAttention);
  if (attentionTab) return attentionTab;
  return state.activeTabId && tabs.includes(state.activeTabId)
    ? state.activeTabId
    : tabs.at(-1);
}

export function focusRetainedApplicationPage(
  state: BrowserState,
  owner: string,
): boolean {
  const tab = retainedApplicationTab(state, owner);
  return tab ? showTab(state, tab) : false;
}
