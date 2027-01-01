import { supplementOwnBrowserIdentityAnswers } from "../send-records/own-browser-identity-answers";
import type {
  ApplicationAttemptProgress,
  ApplicationRow,
  ApplyExecutionResult,
  JobDetail,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { accessKind } from "../run/application-access-kind";
import { resolveApplicationSendReview } from "../preparation/application-final-review-snapshot";

import type { readApplicationAdmission } from "../admission/application-admission";
import type { loadApplicationRunResume } from "../preparation/application-run-resume";
import type { loadApplicationRunSettings } from "../admission/application-run-settings";
import type { readApplicationRunHistory } from "../send-records/application-run-history";
import type { createFormProgressWriter } from "../run/application-form-progress";
import type { executeApplicationForm } from "../run/application-form-execution";
import type {
  createSendState,
  createFormProgress,
  createConfirmedProgress,
} from "../attempts/application-attempt-state";

type ReadApplicationFinalResultInput = {
  signal: AbortSignal;
  sendState: ReturnType<typeof createSendState>;
  earlierSend: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["earlierSend"];
  identity: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  snapshotFor: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["snapshotFor"];
  formProgress: ReturnType<typeof createFormProgress>;
  previous: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  row: ApplicationRow;
  confirmedProgress: ReturnType<typeof createConfirmedProgress>;
  profile: NonNullable<ReturnType<typeof readApplicationAdmission>>["profile"];
  job: JobDetail;
  target: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  handoffReview: NonNullable<
    ReturnType<typeof createFormProgressWriter>
  >["handoffReview"];
  openQuestions: ReturnType<ApplicationStore["needsYou"]["openFactQuestions"]>;
  result: NonNullable<
    Awaited<ReturnType<typeof executeApplicationForm>>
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

export function collectApplicationFinalQuestions(state: {
  prepared: NonNullable<
    ReturnType<typeof resolveApplicationSendReview>
  >["prepared"];
  openQuestions: ReturnType<ApplicationStore["needsYou"]["openFactQuestions"]>;
  result: ApplyExecutionResult;
  previousQuestions: Map<string, ApplyExecutionResult["questions"][number]>;
  applications: ApplicationStore;
  row: ApplicationRow;
}) {
  const {
    prepared,
    openQuestions,
    result,
    previousQuestions,
    applications,
    row,
  } = state;

  const settled = new Set(prepared?.settledQuestionIds);
  const settledIds = openQuestions
    .map(({ task }) => task.id)
    .filter((id) => settled.has(id));
  const questions = [...result.questions];
  if (result.state !== "ready") {
    // Keep context for cards on earlier steps and answers given directly
    // to this application, so the next attempt can still use them.
    const stillOpen = new Set(
      openQuestions
        .filter(({ task }) => !settled.has(task.id))
        .map(({ fieldKey }) => fieldKey),
    );
    const asked = new Set(questions.map(({ id }) => id));
    for (const question of previousQuestions.values()) {
      if (
        !asked.has(question.id) &&
        (stillOpen.has(question.id) ||
          applications.needsYou.fieldAnswer(row.id, question.id))
      )
        questions.push(question);
    }
  }
  return { settledIds, questions };
}
