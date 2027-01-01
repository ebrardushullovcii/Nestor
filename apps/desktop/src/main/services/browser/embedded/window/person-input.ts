import { traceEvent } from "@nestor/core/run-trace";

import type { BrowserState } from "../embedded-browser-state";
import { describeOperations, emit } from "./published-state";
import { clearIdleAutomationCloseTimer } from "../automation/idle-close";
import { openTabForPerson } from "../tab-management/tab-handover";
import { clearFocusReleaseTimer } from "./focus-emulation";
import { schedulePreparedFormSyncForTab } from "../application-forms/prepared-form-saves";
import { isPointerOverPage } from "./page-placement";
import { revokeLoan } from "../tab-management/lent-tabs";

/** Why a run stopped when the person stepped into its tab. */
const STEPPED_IN_ABORT_MESSAGE =
  "Stopped because you stepped into the browser. Hand it back with Resume agent and Job Finder carries on, or press Try again.";

export function handleUserInput(
  state: BrowserState,
  tabId: string,
  kind: "pointer" | "key",
  key?: { code: string; key: string },
): void {
  const page = state.pageMap.get(tabId);
  if (!page) return;
  if (kind === "pointer") {
    // Every press automation sends is noted before it reaches the page,
    // so a mouse-down with no noted press behind it is the person's own
    // click, even a second click without moving the pointer or one just
    // after the agent's own input.
    if (state.agentPresses.claimPress(page.id)) return;
    if (!isPointerOverPage(state, page)) return;
  } else {
    if (key && state.agentPresses.claimKey(page.id, key)) return;
  }
  notePersonInput(state, page.id);
  if (state.lentTabs.has(page.id)) {
    // The person's click or key in a lent tab takes it back from the
    // assistant, and only from the assistant (ADR 0038).
    revokeLoan(state, page.id, "You took this tab back.");
    if (state.personTabs.has(page.id)) return;
  }
  const focusAction = getEmbeddedBrowserFocusAction({
    focusedTabId: page.id,
    operations: describeOperations(state),
    parked: state.parkedTabs.has(page.id),
    // A tab the person opened is already theirs; no run works there.
    held: state.heldTabs.has(page.id) || state.personTabs.has(page.id),
    bannerOnTab:
      (state.parkedTabs.get(page.id) ?? null) !== null ||
      state.tabAttentions.has(page.id) ||
      (state.attention !== null && state.attentionTabId === page.id),
    handoverPending: state.handoverPromise !== null,
  });
  if (focusAction.type === "dismiss_attention") {
    // Dismiss transient notices on input. A bound task keeps its action.
    if (
      state.parkedTabs.has(page.id) &&
      !state.parkedTabs.get(page.id)?.handoff
    )
      state.parkedTabs.set(page.id, null);
    if (
      state.tabAttentions.has(page.id) &&
      !state.tabAttentions.get(page.id)?.handoff
    )
      state.tabAttentions.delete(page.id);
    if (state.attentionTabId === page.id) {
      state.attention = null;
      state.attentionTabId = null;
    }
    emit(state);
  } else if (focusAction.type === "take_tab") {
    takeTab(state, page.id, focusAction.operationIds);
  }
}

/** Called only after the native input ledger has excluded automation. */
function notePersonInput(state: BrowserState, tabId: string): void {
  clearIdleAutomationCloseTimer(state);
  const applicationKeys = [...state.ownedTabs.entries()]
    .filter(([, tabs]) => tabs.has(tabId))
    .map(([key]) => key);
  traceEvent("operator_action", {
    tabId,
    applicationKeys,
    source: "native user input ledger",
  });
  state.personInputTabs.add(tabId);
  state.personInputAt.set(tabId, Date.now());
  // An idle prepared form has no running claim, but its guard and network
  // interception still belong to automation. Release that exact tab first.
  const owned = [...state.ownedTabs.values()].some((tabs) => tabs.has(tabId));
  if (owned && !state.heldTabs.has(tabId)) {
    const claims = describeOperations(state).filter((operation) =>
      operation.tabIds.includes(tabId),
    );
    takeTab(
      state,
      tabId,
      claims.map((claim) => claim.id),
    );
  } else openTabForPerson(state, tabId);
  schedulePreparedFormSyncForTab(state, tabId);
}

function takeTab(
  state: BrowserState,
  tabId: string,
  operationIds: readonly string[],
  message = STEPPED_IN_ABORT_MESSAGE,
): void {
  clearIdleAutomationCloseTimer(state);
  const stopping = [...state.operationClaims.entries()].filter(([, claim]) =>
    operationIds.includes(claim.id),
  );
  const owners = stopping
    .map(([, claim]) => claim.owner)
    .filter((owner): owner is string => Boolean(owner));
  state.heldTabs.set(tabId, [...(state.heldTabs.get(tabId) ?? []), ...owners]);
  clearFocusReleaseTimer(state, tabId);
  state.focusEmulationDesired.delete(tabId);
  // Release before aborting: a stopped run closes its page on the way out,
  // and that close must find the page already gone from automation.
  state.bridge?.releasePage(tabId);
  openTabForPerson(state, tabId);
  for (const [controller] of stopping)
    controller.abort(new DOMException(message, "AbortError"));
  emit(state);
}

/**
 * A toolbar action on one tab (navigate, reload, close, take control)
 * during automation is the person stepping into that tab: the runs working
 * there stop, as they would for a click on the page.
 */
export function takeTabByPerson(
  state: BrowserState,
  tabId: string,
  holdEvenIfIdle: boolean,
  claimedOnly = false,
): void {
  if (state.heldTabs.has(tabId) || !state.pageMap.has(tabId)) return;
  const action = getEmbeddedBrowserFocusAction({
    focusedTabId: tabId,
    operations: describeOperations(state),
    closingTab: claimedOnly,
    parked: state.parkedTabs.has(tabId),
    held: false,
    bannerOnTab: false,
    handoverPending: false,
  });
  if (action.type === "take_tab")
    takeTab(
      state,
      tabId,
      action.operationIds,
      claimedOnly
        ? "Stopped because you closed the browser tab. Press Try again when you are ready."
        : STEPPED_IN_ABORT_MESSAGE,
    );
  else if (holdEvenIfIdle && !state.parkedTabs.has(tabId))
    takeTab(state, tabId, []);
}

type EmbeddedBrowserFocusAction =
  | { type: "none" }
  /** Hide the banner for this tab; nothing stops. */
  | { type: "dismiss_attention" }
  /** The person takes this tab over: stop exactly these runs, nothing else. */
  | { type: "take_tab"; operationIds: string[] };

interface EmbeddedBrowserFocusOperation {
  id: string;
  /** Tabs this run is known to be working in; empty when not yet known. */
  tabIds: readonly string[];
}

/**
 * What a person's click or keypress on one tab does (ADR 0024: stepping in
 * hands over that tab, and nothing else pauses).
 *
 * - A tab the person already holds: nothing more happens.
 * - A tab a run is working in: that run stops, and only that run.
 * - A tab parked for the person (a sign-in, a check): helping there is
 *   task-local; it never stops work in other tabs, however many clicks and
 *   keystrokes it takes.
 * - Any other tab: nothing stops. A run must claim its tab before using it.
 */
function getEmbeddedBrowserFocusAction(input: {
  focusedTabId: string;
  operations: readonly EmbeddedBrowserFocusOperation[];
  parked: boolean;
  held: boolean;
  bannerOnTab: boolean;
  handoverPending: boolean;
  /**
   * The person is closing this tab rather than stepping into it. Only runs
   * that work in it stop: a run with no tab yet (an application waiting for
   * a free tab) was stopped as "you took over" by the close that freed one.
   */
  closingTab?: boolean;
}): EmbeddedBrowserFocusAction {
  if (input.held || input.handoverPending) return { type: "none" };
  const owners = input.operations
    .filter((operation) => operation.tabIds.includes(input.focusedTabId))
    .map((operation) => operation.id);
  if (owners.length > 0) return { type: "take_tab", operationIds: owners };
  if (input.parked) {
    return input.bannerOnTab ? { type: "dismiss_attention" } : { type: "none" };
  }
  if (input.closingTab) return { type: "none" };
  return input.bannerOnTab ? { type: "dismiss_attention" } : { type: "none" };
}
