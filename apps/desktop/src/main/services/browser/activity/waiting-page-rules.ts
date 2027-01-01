import type { ExecuteApplicationFlowInput } from "@nestor/browser-runtime";
import type { ApplyExecutionResult } from "@nestor/contracts";
import { canReclaimWaitingForm } from "../embedded/application-forms/waiting-form-memory";

// An application attempt in these states leaves no page waiting on the person.
export const WAITING_PAGE_ENDS = new Set<string>([
  "failed",
  "submitted",
  "cancelled",
  "unsupported",
]);

function hasLiveSiteBlocker(result: ApplyExecutionResult): boolean {
  return (
    result.blocker !== null &&
    result.blocker.code !== "missing_candidate_answer"
  );
}

/**
 * Paused only on Needs you answers or an eligibility choice: no step on the
 * page, no send. The person answers in Needs you and the form refills on
 * resume, so its page closes as soon as it can be reclaimed safely.
 */
export function isQuestionOnlyWait(result: ApplyExecutionResult): boolean {
  return (
    result.state === "paused" &&
    result.outcome === null &&
    result.submittedAt === null &&
    !hasLiveSiteBlocker(result)
  );
}

// Do not pin the whole execution input (artifacts, tools and callbacks)
// for the lifetime of a waiting page. Only a live check needs the result.
export function waitingPageReclaimCheck(
  { canReclaimWaitingPage, restorableByRefill }: ExecuteApplicationFlowInput,
  result: ApplyExecutionResult,
): () => boolean {
  const eligible = canReclaimWaitingForm({
    state: result.state,
    sendOutcome: result.outcome,
    hasUnrecoverableBlocker: hasLiveSiteBlocker(result),
    hasRecoverableState:
      Boolean(canReclaimWaitingPage) ||
      restorableByRefill === true ||
      (restorableByRefill !== false && result.state === "ready"),
  });
  if (!eligible) return () => false;
  return canReclaimWaitingPage
    ? () => canReclaimWaitingPage(result)
    : () => true;
}
