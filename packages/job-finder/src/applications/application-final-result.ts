import { supplementOwnBrowserIdentityAnswers } from "./uncertain-send-settlement";
import type {
  ApplicationAttemptProgress,
  ApplicationRow,
  ApplyExecutionResult,
  JobDetail,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { accessKind } from "./application-access-kind";
import type { ApplicationStepResult } from "./application-step-runner";
import { resolveApplicationSendReview } from "./application-final-review-snapshot";
import { collectApplicationFinalQuestions } from "./application-final-questions";
import type { readApplicationAdmission } from "./application-admission";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { readApplicationRunHistory } from "./application-run-history";
import type { createFormProgressWriter } from "./application-form-progress";
import type { executeApplicationForm } from "./application-form-execution";
import type {
  createSendState,
  createFormProgress,
  createConfirmedProgress,
} from "./application-attempt-state";

type ReadApplicationFinalResultInput = {
  signal: AbortSignal;
  sendState: ReturnType<typeof createSendState>;
  earlierSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["earlierSend"];
  identity: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  snapshotFor: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["snapshotFor"];
  formProgress: ReturnType<typeof createFormProgress>;
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  row: ApplicationRow;
  confirmedProgress: ReturnType<typeof createConfirmedProgress>;
  profile: NonNullable<ReturnType<typeof readApplicationAdmission>>["profile"];
  job: JobDetail;
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  handoffReview: NonNullable<
    ReturnType<typeof createFormProgressWriter>
  >["handoffReview"];
  openQuestions: ReturnType<ApplicationStore["needsYou"]["openFactQuestions"]>;
  result: NonNullable<
    ApplicationStepResult<ReturnType<typeof executeApplicationForm>>
  >["result"];
  previousQuestions: Map<string, ApplyExecutionResult["questions"][number]>;
  applications: ApplicationStore;
};

export function readApplicationFinalResult(
  state: ReadApplicationFinalResultInput,
) {
  const {
    signal,
    earlierSend,
    identity,
    sendSnapshots,
    snapshotFor,
    previous,
    row,
    profile,
    job,
    target,
    handoffReview,
    openQuestions,
    result,
    previousQuestions,
    applications,
  } = state;

  signal.throwIfAborted();
  const {
    recordedSend,
    reviewSend,
    snapshot,
    prepared,
    isOwnBrowserHandoff,
    reviewResolvedFromSendSnapshot,
  } = resolveApplicationSendReview({
    sendState: state.sendState,
    earlierSend,
    identity,
    sendSnapshots,
    snapshotFor,
    formProgress: state.formProgress,
    previous,
    row,
    confirmedProgress: state.confirmedProgress,
  });
  if (isOwnBrowserHandoff) {
    state.formProgress.review = supplementOwnBrowserIdentityAnswers(
      state.formProgress.review,
      profile,
      {
        siteLabel: job.company,
        pageUrl:
          state.formProgress.review?.pageUrl ?? prepared?.finalUrl ?? target,
      },
    );
  }
  const accessHandoff = prepared?.pauses.some((pause) =>
    accessKind(pause.blocker),
  );
  if (accessHandoff)
    state.formProgress.review = handoffReview(state.formProgress.review);
  const { settledIds, questions } = collectApplicationFinalQuestions({
    prepared,
    openQuestions,
    result,
    previousQuestions,
    applications,
    row,
  });
  return {
    recordedSend,
    reviewSend,
    isOwnBrowserHandoff,
    accessHandoff,
    snapshot,
    prepared,
    reviewResolvedFromSendSnapshot,
    settledIds,
    questions,
  };
}
