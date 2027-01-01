import { toFormReplayPreparedSnapshot } from "../../applying/preparation/prepared-application-snapshot";
import type { ApplyExecutionResult } from "@nestor/contracts";
import { readSavedApplicationAnswers } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import type { createApplyFormPreparer } from "../../applying/preparation/agent-application-preparation";
import type { applicationAnswerDependencies } from "../run/answer-dependencies";
import type { readApplicationLinkedAnswers } from "./application-linked-answers";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";
import type { checkPreparedApplicationPage } from "../page-handoffs/prepared-page-probe";

type BuildPreparationReplayInputInput = {
  preparedSnapshot: NonNullable<
    Awaited<ReturnType<typeof verifyApplicationPreparedResume>>
  >["preparedSnapshot"];
  previous: NonNullable<
    Awaited<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
  keptPage: boolean;
  earlierStep:
    | NonNullable<ApplyExecutionResult["stepReceipts"]>[number]
    | undefined;
  preparedSnapshotProbe: NonNullable<
    Awaited<ReturnType<typeof checkPreparedApplicationPage>>
  >["preparedSnapshotProbe"];
  answerDependencies: ReturnType<typeof applicationAnswerDependencies>;
  jobs: JobStore;
  origin: string;
  readLinkedAnswers: NonNullable<
    ReturnType<typeof readApplicationLinkedAnswers>
  >["readLinkedAnswers"];
};

export function buildPreparationReplayInput(
  state: BuildPreparationReplayInputInput,
) {
  const {
    preparedSnapshot,
    previous,
    keptPage,
    earlierStep,
    preparedSnapshotProbe,
    answerDependencies,
    jobs,
    origin,
    readLinkedAnswers,
  } = state;

  function hasEarlierAnswersOrFormAddress() {
    return (
      preparedSnapshot ||
      (previous && (previous.reviewCard || previous.execution.replay.lastUrl))
    );
  }
  function readPreviousFormEntry() {
    return (
      previous?.reviewCard?.pageUrl ??
      previous?.execution.replay.lastUrl ??
      preparedSnapshot?.formUrl ??
      undefined
    );
  }
  function readPreviousReplayAttachments() {
    return keptPage
      ? []
      : (previous?.reviewCard?.attachments ??
          preparedSnapshot?.attachmentReceipts ??
          []);
  }
  function readPreviousReplayAnswers() {
    return (
      previous?.reviewCard?.answers ??
      (preparedSnapshot?.answers ?? []).map((entry) => ({
        ...entry,
        written: false,
        groundedIn: [],
      }))
    );
  }
  return {
    // Earlier recorded answers, files and path are facts for the model.
    // Only its explicit tool calls may restore anything to the page.
    ...(hasEarlierAnswersOrFormAddress()
      ? {
          replay: {
            answers: readPreviousReplayAnswers(),
            attachments: readPreviousReplayAttachments(),
            path: previous?.execution.formPath ?? [],
            formUrl: readPreviousFormEntry(),
            ...(earlierStep
              ? {
                  formStep: {
                    label: earlierStep.stepLabel,
                    index: earlierStep.stepIndex,
                    total: earlierStep.stepTotal,
                  },
                }
              : {}),
            ...(preparedSnapshot && preparedSnapshotProbe
              ? {
                  preparedSnapshot: toFormReplayPreparedSnapshot(
                    preparedSnapshot,
                    preparedSnapshotProbe,
                  ),
                }
              : {}),
          },
          // The letter that replay recorded; a letter the person
          // approved since replaces it (replayWithApprovedLetter).
          earlierLetterText:
            previous?.reviewCard?.letter?.text ??
            preparedSnapshot?.letterText ??
            null,
        }
      : {}),
    readReusableAnswers: () =>
      Promise.resolve([
        ...answerDependencies.includeContext(
          readSavedApplicationAnswers(jobs, undefined, origin),
        ),
        ...readLinkedAnswers().localAnswers,
      ]),
  } satisfies Partial<Parameters<typeof createApplyFormPreparer>[0]>;
}
