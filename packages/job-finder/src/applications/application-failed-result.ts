import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationReviewCard,
  ApplicationRow,
  ApplyExecutionResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { formatSiteQuotaPauseReason } from "./pacing-and-quota";
import type { ApplicationServiceDeps } from "./application-service-deps";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import { finishTechnicalApplicationFailure } from "./application-technical-failure";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { buildRetainedPagePolicy } from "./application-retained-page-policy";
import type { executeApplicationForm } from "./application-form-execution";
import type { saveFinalApplicationWork } from "./application-final-storage";
import type { createFormProgress } from "./application-attempt-state";

type FinishFailedApplicationResultInput = {
  shouldRetainFailedApplicationPage: NonNullable<
    ReturnType<typeof buildRetainedPagePolicy>
  >["shouldRetainFailedApplicationPage"];
  result: NonNullable<
    ApplicationStepResult<ReturnType<typeof executeApplicationForm>>
  >["result"];
  browser: BrowserSessionRuntime;
  identity: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  current: (row: ApplicationRow) => boolean;
  row: ApplicationRow;
  signal: AbortSignal;
  applications: ApplicationStore;
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  formProgress: ReturnType<typeof createFormProgress>;
  requeueAfterNetworkLoss: (
    row: ApplicationRow,
    signal: AbortSignal,
  ) => Promise<boolean>;
  uploadRepaired: (
    row: ApplicationRow,
    result: ApplyExecutionResult,
    review: ApplicationReviewCard | null,
  ) => boolean;
  deps: ApplicationServiceDeps;
  recordedSiteQuotaCooldown: NonNullable<
    ReturnType<typeof saveFinalApplicationWork>
  >["recordedSiteQuotaCooldown"];
  closePage: (id: number, attempt: number) => Promise<void>;
};

export function* finishFailedApplicationResult(
  state: FinishFailedApplicationResultInput,
) {
  const {
    shouldRetainFailedApplicationPage,
    result,
    browser,
    identity,
    current,
    row,
    signal,
    applications,
    sanitizedResult,
    requeueAfterNetworkLoss,
    uploadRepaired,
    deps,
    recordedSiteQuotaCooldown,
    closePage,
  } = state;

  const finishTechnicalApplicationFailureResult =
    yield* finishTechnicalApplicationFailure({
      shouldRetainFailedApplicationPage,
      result,
      browser,
      identity,
      current,
      row,
      signal,
      applications,
      sanitizedResult,
      formProgress: state.formProgress,
      requeueAfterNetworkLoss,
      uploadRepaired,
    });
  if (!finishTechnicalApplicationFailureResult) return;
  const { retainedTechnicalFailure, finishTechnicalFailure } =
    finishTechnicalApplicationFailureResult;
  if (yield* waitFor(deps.isHoldingCurrent())) {
    applications.continuePreparation(row.id, row.attempt);
    return;
  }
  if (
    !retainedTechnicalFailure &&
    (result.state === "failed" || result.state === "unsupported")
  ) {
    const nextState =
      result.blocker?.code === "application_closed"
        ? "closed"
        : recordedSiteQuotaCooldown
          ? "stopped"
          : "failed";
    function readPreparationFailureReason() {
      return recordedSiteQuotaCooldown
        ? formatSiteQuotaPauseReason(recordedSiteQuotaCooldown)
        : sanitizedResult.detail?.trim() ||
            sanitizedResult.summary?.trim() ||
            sanitizedResult.blocker?.summary?.trim() ||
            (nextState === "failed"
              ? "The application could not finish."
              : null);
    }
    const failureReason = readPreparationFailureReason();
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: nextState,
      ...(failureReason ? { error: failureReason } : {}),
    });
    yield* waitFor(closePage(row.id, row.attempt));
    if (result.state === "failed")
      yield* waitFor(requeueAfterNetworkLoss(row, signal));
    return;
  }
  const skipReason =
    sanitizedResult.alreadyApplied?.evidence ?? sanitizedResult.skipReason;
  if (skipReason) {
    // Stop or a new attempt may have taken the row meanwhile; the skip is
    // then theirs to decide. A row still this run's never stays running.
    if (!applications.skip(row.id, row.attempt, skipReason) && current(row))
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "failed",
        error: skipReason,
      });
    yield* waitFor(closePage(row.id, row.attempt));
    return;
  }
  return { retainedTechnicalFailure, finishTechnicalFailure };
}
