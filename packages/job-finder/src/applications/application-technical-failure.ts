import type { applicationIdentity } from "./application-identity";
import { UPLOAD_REPAIR_QUESTION_ID } from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationReviewCard,
  ApplicationRow,
  ApplyExecutionResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import { waitFor } from "./application-step-runner";
import type { createFormProgress } from "./application-attempt-state";

type FinishTechnicalApplicationFailureInput = {
  shouldRetainFailedApplicationPage: (
    execution: ApplyExecutionResult,
  ) => boolean;
  result: ApplyExecutionResult;
  browser: BrowserSessionRuntime;
  identity: ReturnType<typeof applicationIdentity>;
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
};

export function* finishTechnicalApplicationFailure(
  state: FinishTechnicalApplicationFailureInput,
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
  } = state;

  const retainedTechnicalFailure = shouldRetainFailedApplicationPage(result);
  const finishTechnicalFailure = async () => {
    // Only this live, cancelled-checked attempt may retain its owned binding.
    // A provider/read outage creates no personal question or automatic retry.
    const retained = await browser
      .hasApplicationPageBinding?.("target_site", identity.resultId)
      .catch(() => false);
    // A grounding failure says which answer it could not confirm (council D4).
    // Assigned by the preparer callback, so read it without narrowing.
    if (result.companionCommandTimeout) {
      if (current(row) && !signal.aborted)
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error: [
            sanitizedResult.detail,
            retained
              ? "The application tab is still open. Try again."
              : "Try again in the paired browser.",
          ].join(" "),
        });
      return;
    }
    const technical = state.formProgress.agent;
    const grounding =
      technical?.technicalFailure?.code === "answer_grounding_unavailable"
        ? technical.outcome === "stuck"
          ? technical.reason
          : "Nestor could not finish checking the remaining application answers. Your page and answers are kept. Try again."
        : null;
    if (current(row) && !signal.aborted)
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "failed",
        error: grounding
          ? retained
            ? grounding
            : grounding.replace(
                "Your page and answers are kept.",
                "The page is unavailable; your recorded answers are kept.",
              )
          : retained
            ? "Nestor could not read this form after three tries. The page and your answers are kept. Try again."
            : "Nestor could not read this form after three tries. The page is unavailable; your recorded answers are kept. Try again.",
      });
  };
  if (retainedTechnicalFailure && result.questions.length === 0) {
    yield* waitFor(finishTechnicalFailure());
    yield* waitFor(requeueAfterNetworkLoss(row, signal));
    return;
  }
  // The site took the file this time: its upload item is done, even when
  // the form now stops on another question.
  if (
    (result.state === "ready" ||
      result.questions.some((question) => question.status === "detected")) &&
    uploadRepaired(row, result, state.formProgress.currentReview)
  )
    applications.needsYou.dropQuestion(
      row.id,
      row.attempt,
      UPLOAD_REPAIR_QUESTION_ID,
    );
  return { retainedTechnicalFailure, finishTechnicalFailure };
}
