import {
  APPLY_ENDED_WITHOUT_REASON,
  type ApplicationRow,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { formatSiteQuotaPauseReason } from "./pacing-and-quota";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import { waitFor } from "./application-step-runner";

type RecordApplicationNonReadyResultInput = {
  result: ApplyExecutionResult;
  switchedToAlwaysApplyMidRun: boolean;
  jobs: JobStore;
  applications: ApplicationStore;
  row: ApplicationRow;
  recordedSiteQuotaCooldown: null;
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  closePage: (id: number, attempt: number) => Promise<void>;
};

export function* recordApplicationNonReadyResult(
  state: RecordApplicationNonReadyResultInput,
) {
  const {
    result,
    switchedToAlwaysApplyMidRun,
    jobs,
    applications,
    row,
    recordedSiteQuotaCooldown,
    sanitizedResult,
    closePage,
  } = state;

  if (result.state !== "ready") {
    if (switchedToAlwaysApplyMidRun && result.state === "paused") {
      // The person switched to Always apply (or confirmed this job) while
      // this attempt was in flight under ask_once, and nothing else blocks
      // it: queue one fresh attempt under always_apply instead of failing or
      // asking for confirmation.
      jobs.transaction(() => {
        applications.confirmEligibilityConflict(row.id);
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "stopped",
        });
        applications.retryPreparation(row.id, row.attempt, {
          automatic: true,
        });
      });
      return;
    }
    const nextState =
      result.blocker?.code === "application_closed"
        ? "closed"
        : result.state === "cancelled" || recordedSiteQuotaCooldown
          ? "stopped"
          : "failed";
    const failureReason = recordedSiteQuotaCooldown
      ? formatSiteQuotaPauseReason(recordedSiteQuotaCooldown)
      : sanitizedResult.detail?.trim() ||
        sanitizedResult.summary?.trim() ||
        sanitizedResult.blocker?.summary?.trim() ||
        (nextState === "failed"
          ? "The application could not finish."
          : nextState === "stopped"
            ? APPLY_ENDED_WITHOUT_REASON
            : null);
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: nextState,
      ...(failureReason ? { error: failureReason } : {}),
    });
    yield* waitFor(closePage(row.id, row.attempt));
    return;
  }
  return true;
}
