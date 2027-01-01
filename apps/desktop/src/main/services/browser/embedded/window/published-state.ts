import {
  DesktopBrowserStateSchema,
  type DesktopBrowserState,
  type DesktopBrowserAttention,
} from "@nestor/contracts";
import { browserDisplayUrl } from "../page-lifecycle/browser-navigation";
import type { BrowserState } from "../embedded-browser-state";

const BACKSTAGE_STATE_EMIT_COALESCE_MS = 100;

export function visibleAttention(
  state: BrowserState,
): DesktopBrowserAttention | null {
  if (state.activeTabId) {
    return (
      tabAttention(state, state.activeTabId) ??
      (state.attention && state.attentionTabId === null
        ? state.attention
        : null)
    );
  }
  return state.attention;
}

function tabAttention(
  state: BrowserState,
  id: string,
): DesktopBrowserAttention | null {
  const handoff = state.applicationHandoffs.get(id);
  if (handoff) return handoff;
  const tabNotice = state.tabAttentions.get(id);
  if (tabNotice) return tabNotice;
  if (state.attention && state.attentionTabId === id) return state.attention;
  return state.parkedTabs.get(id) ?? null;
}

export function onStateChanged(
  state: BrowserState,
  listener: (state: DesktopBrowserState) => void,
): () => void {
  state.stateListeners.add(listener);
  return () => state.stateListeners.delete(listener);
}

export function getState(state: BrowserState): DesktopBrowserState {
  // A stopped task on another tab does not describe this page. A prepared
  // form the person owns has no interrupted task for Resume to carry on.
  const paused =
    state.activityPaused ||
    state.closedByPerson ||
    Boolean(
      state.activeTabId &&
      (state.heldTabs.get(state.activeTabId)?.length ?? 0) > 0,
    );
  const activeOperations = [...state.operations.entries()].filter(
    ([controller]) => {
      const claim = state.operationClaims.get(controller);
      return (
        !claim ||
        Boolean(state.activeTabId && claim.tabs.has(state.activeTabId))
      );
    },
  );
  const checkingSites = new Map<string, string>();
  for (const claim of state.operationClaims.values()) {
    if (!claim.checkingSite) continue;
    for (const id of claim.tabs) checkingSites.set(id, claim.checkingSite);
  }
  return DesktopBrowserStateSchema.parse({
    revision: state.revision,
    passwordPrompt: state.passwordManager?.prompt(state.activeTabId) ?? null,
    unboundSendNotice: state.unboundSendNotice,
    sourceAccessNotice: state.sourceAccessNotice,
    sentNotice: state.sentNotice,
    phase: state.closing
      ? "closing"
      : state.closed
        ? "closed"
        : state.handoverPromise
          ? "pausing"
          : visibleAttention(state)
            ? "needs_you"
            : activeOperations.length > 0
              ? "working"
              : paused
                ? "paused"
                : "ready",
    presentation: state.presentation,
    activeTabId: state.activeTabId,
    activity: activeOperations.at(-1)?.[1] ?? null,
    attention: visibleAttention(state),
    automationPaused: paused,
    tabs: [...state.pageMap.values()]
      .filter((page) => !page.contents.isDestroyed())
      .map((page) => ({
        id: page.id,
        handoffTaskId: tabAttention(state, page.id)?.handoff?.id,
        checkingSite: checkingSites.get(page.id),
        title: (
          (state.applicationTabLabels.get(page.id)?.url ===
          page.contents.getURL()
            ? state.applicationTabLabels.get(page.id)?.title
            : null) ||
          page.contents.getTitle() ||
          "New tab"
        ).slice(0, 300),
        url: browserDisplayUrl(page.contents.getURL()),
        loading: page.contents.isLoading(),
        canGoBack: page.contents.navigationHistory.canGoBack(),
        canGoForward: page.contents.navigationHistory.canGoForward(),
      })),
  });
}

function clearCoalescedEmit(state: BrowserState): void {
  if (state.coalescedEmitTimer) {
    clearTimeout(state.coalescedEmitTimer);
    state.coalescedEmitTimer = null;
  }
}

export function scheduleCoalescedEmit(state: BrowserState): void {
  if (state.closing || state.coalescedEmitTimer) return;
  state.coalescedEmitTimer = setTimeout(() => {
    state.coalescedEmitTimer = null;
    emit(state);
  }, BACKSTAGE_STATE_EMIT_COALESCE_MS);
  state.coalescedEmitTimer.unref?.();
}

export function emit(state: BrowserState): void {
  clearCoalescedEmit(state);
  state.revision += 1;
  const shown = getState(state);
  for (const listener of state.stateListeners) listener(shown);
  if (state.window && !state.window.isDestroyed()) {
    state.window.webContents.send("browser:state-changed", shown);
  }
}

export function isPausedForPerson(state: BrowserState): boolean {
  return (
    state.activityPaused || state.closedByPerson || state.heldTabs.size > 0
  );
}

export function describeOperations(
  state: BrowserState,
): Array<{ id: string; tabIds: string[] }> {
  return [...state.operations.keys()].map((controller) => {
    const claim = state.operationClaims.get(controller);
    return { id: claim?.id ?? "", tabIds: claim ? [...claim.tabs] : [] };
  });
}
