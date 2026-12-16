import type { WaitingFormMemory } from "@nestor/contracts";

// Only inactive waiting pages with durable recoverable state (never post-send
// verification / uncertain-send tabs or unrecoverable paused handoffs) may be
// reclaimed to keep waiting-form memory bounded. The Speed setting sets how
// many live waiting pages stay open. A real board's form uses about 200 MiB
// working set, so the budget is that much per live page. Both are reclamation
// targets, not admission gates: waiting pages do not consume working slots.
export const MAX_LIVE_WAITING_FORMS = 3;
export const WAITING_FORM_BUDGET_PER_PAGE = 200 * 1024 * 1024;
export const WAITING_FORM_MEMORY_BUDGET =
  MAX_LIVE_WAITING_FORMS * WAITING_FORM_BUDGET_PER_PAGE;

export interface WaitingFormReclaimEligibility {
  /** Execution state of the waiting page (`ready`, `paused`, `failed`, etc.). */
  state: string;
  /** Recorded or observed send outcome on this attempt (`outcome_uncertain`, `submitted`, etc.). */
  sendOutcome?: string | null;
  /** True when the tab is waiting on a post-send email/code verification step or holds a consumed send. */
  hasPostSendVerification?: boolean;
  /** True when the tab is paused on a live site blocker (sign-in, CAPTCHA, MFA, manual step, upload repair). */
  hasUnrecoverableBlocker?: boolean;
  /** True when durable recoverable state (exact snapshot or persisted review/prepared snapshot) exists. */
  hasRecoverableState: boolean;
}

/**
 * Waiting-form reclamation closes an inactive page only when closing it cannot
 * lose a post-send verification / uncertain-send tab or a paused tab without
 * durable recoverable state. Inactive pages with durable recoverable state
 * remain reclaimable so waiting-form memory stays bounded.
 */
export function canReclaimWaitingForm(
  input: WaitingFormReclaimEligibility,
): boolean {
  if (input.hasPostSendVerification) return false;
  if (
    input.sendOutcome === "outcome_uncertain" ||
    input.sendOutcome === "submitted"
  ) {
    return false;
  }
  if (input.hasUnrecoverableBlocker) return false;
  if (!input.hasRecoverableState) return false;
  return input.state === "ready" || input.state === "paused";
}

export function measureWaitingFormMemory(input: {
  recordedAt: string;
  tabs: Array<{
    tabId: string;
    processId: number;
    subframeProcessIds?: readonly number[];
    backgroundThrottled: boolean;
  }>;
  processes: Array<{ pid: number; memory: { workingSetSize: number } }>;
  budgetBytes?: number;
}): WaitingFormMemory {
  const budgetBytes = input.budgetBytes ?? WAITING_FORM_MEMORY_BUDGET;
  const bytesByPid = new Map(
    input.processes.map(({ pid, memory }) => [
      pid,
      Math.round(memory.workingSetSize * 1024),
    ]),
  );
  const pids = new Set<number>();
  const tabs = input.tabs.map((tab) => {
    const tabPids = new Set<number>([tab.processId]);
    for (const subframePid of tab.subframeProcessIds ?? []) {
      if (Number.isInteger(subframePid) && subframePid > 0) {
        tabPids.add(subframePid);
      }
    }
    for (const pid of tabPids) pids.add(pid);
    const mainBytes = bytesByPid.get(tab.processId);
    const tabBytes =
      mainBytes === undefined
        ? null
        : [...tabPids].reduce(
            (sum, pid) => sum + (bytesByPid.get(pid) ?? 0),
            0,
          );
    return {
      tabId: tab.tabId,
      processId: tab.processId,
      backgroundThrottled: tab.backgroundThrottled,
      processBytes: tabBytes,
    };
  });
  const totalBytes = [...pids].reduce(
    (sum, pid) => sum + (bytesByPid.get(pid) ?? 0),
    0,
  );
  return {
    recordedAt: input.recordedAt,
    budgetBytes,
    totalBytes,
    measurementComplete: tabs.every((tab) => tab.processBytes !== null),
    overBudget: totalBytes > budgetBytes,
    tabs,
  };
}

export function waitingFormsHaveCapacity(memory: WaitingFormMemory): boolean {
  return memory.measurementComplete && memory.totalBytes <= memory.budgetBytes;
}

/**
 * True whenever measured waiting-form memory already exceeds the budget, even
 * if another waiting tab's OS process has not reported metrics yet.
 */
export function waitingFormsOverBudget(memory: WaitingFormMemory): boolean {
  return memory.overBudget || memory.totalBytes > memory.budgetBytes;
}
