import { app } from "electron";
import type { WaitingFormMemory } from "@nestor/contracts";
import {
  WAITING_FORM_BUDGET_PER_PAGE,
  measureWaitingFormMemory,
} from "../application-forms/waiting-form-memory";
import type { BrowserState } from "../embedded-browser-state";

export function hasWaitingFormTabs(state: BrowserState): boolean {
  for (const page of state.pageMap.values()) {
    if (!page.contents.isDestroyed() && isWaitingFormTab(state, page.id))
      return true;
  }
  return false;
}

/**
 * A retained application form has its own reclamation target. Only forms
 * with a verified exact refill can be discarded. A search page parked for
 * the person (a sign-in or a site check) is not a form; counting two such
 * pages (530 and 600 MB on a check page) filled the budget and held every
 * other source of a search at "Waiting for a free tab" (ADR 0051).
 */
function isWaitingFormTab(state: BrowserState, id: string): boolean {
  return (
    [...state.ownedTabs.values()].some(
      (tabs) => tabs.has(id) && !state.reclaimedTabs.has(tabs),
    ) &&
    ![...state.operationClaims.values()].some((claim) => claim.tabs.has(id))
  );
}

/** Read native process metrics; no page content or answer leaves its renderer. */
export function getWaitingFormMemory(state: BrowserState): WaitingFormMemory {
  const tabs = [...state.pageMap.values()].filter(
    (page) => !page.contents.isDestroyed() && isWaitingFormTab(state, page.id),
  );
  return measureWaitingFormMemory({
    recordedAt: new Date().toISOString(),
    tabs: tabs.map((page) => {
      const subframeProcessIds =
        page.contents.mainFrame?.framesInSubtree
          ?.map((frame) =>
            "osProcessId" in frame && typeof frame.osProcessId === "number"
              ? frame.osProcessId
              : null,
          )
          .filter((pid): pid is number => pid !== null && pid > 0) ?? [];
      return {
        tabId: page.id,
        processId: page.contents.getOSProcessId(),
        ...(subframeProcessIds.length > 0 ? { subframeProcessIds } : {}),
        backgroundThrottled: page.contents.getBackgroundThrottling(),
      };
    }),
    processes: tabs.length ? (app.getAppMetrics?.() ?? []) : [],
    budgetBytes:
      Math.max(1, state.liveWaitingLimit) * WAITING_FORM_BUDGET_PER_PAGE,
  });
}
