import {
  isWebPageUrl,
  type ApplicationRow,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import type { describeFormQuestion } from "../applying/questions";
import { type FormQuestion } from "../applying/questions";
import type { readApplicationLinkedAnswers } from "./application-linked-answers";
import type { ApplicationStepResult } from "./application-step-runner";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";

type BuildPreparationQuestionInputInput = {
  initialAnswers: NonNullable<
    ReturnType<typeof readApplicationLinkedAnswers>
  >["initialAnswers"];
  applications: ApplicationStore;
  row: ApplicationRow;
  origin: string;
  earlierQuestionAnswers: (
    | {
        prompt: string;
        answer: string;
        options: string[];
        siteOrigin: string;
        country: string;
        savedAt: number;
        withdrawnAt: number;
      }
    | {
        correctedAt?: number;
        prompt: string;
        answer: string;
        options: string[];
        siteOrigin: string;
        country: string;
        savedAt: number;
        withdrawnAt?: never;
      }
  )[];
  openQuestions: ReturnType<ApplicationStore["needsYou"]["openFactQuestions"]>;
  previousQuestions: Map<string, ApplyExecutionResult["questions"][number]>;
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
  describeForRun: (
    question: FormQuestion,
  ) => ReturnType<typeof describeFormQuestion>;
  pickerAttemptsAfterAnswers: (
    row: ApplicationRow,
    execution: ApplyExecutionResult,
  ) => ApplyExecutionResult["pickerAttempts"];
};

export function buildPreparationQuestionInput(
  state: BuildPreparationQuestionInputInput,
) {
  const {
    initialAnswers,
    applications,
    row,
    origin,
    earlierQuestionAnswers,
    openQuestions,
    previousQuestions,
    previous,
    describeForRun,
    pickerAttemptsAfterAnswers,
  } = state;

  return {
    reusableAnswers: initialAnswers,
    openNeedsYouQuestions: applications.needsYou.openQuestions(),
    earlierQuestionAnswers: [
      ...applications.needsYou.earlierEmployerAnswers(row.id, origin),
      ...applications.needsYou.priorOneRoleAnswers(row.id, origin),
      ...earlierQuestionAnswers,
    ],
    pendingQuestions: openQuestions.map(({ fieldKey, task }) => {
      // A shared card can use different wording, choices and even a
      // different origin from this application's previous field.
      const field = previousQuestions.get(fieldKey);
      const page = field?.currentFieldBinding?.pageUrl;
      return {
        id: task.id,
        prompt: task.prompt,
        input: task.input,
        options: task.options,
        askReason: task.askReason,
        openedAt: task.openedAt,
        scope: task.scope,
        description: field?.description ?? null,
        ...(field
          ? {
              previousField: {
                prompt: field.prompt,
                kind: field.kind,
                isRequired: field.isRequired,
                answerControlType: field.answerControlType,
                answerOptions: field.answerOptions.length
                  ? field.answerOptions
                  : null,
                inputConstraints: field.inputConstraints,
                ...(page && isWebPageUrl(page)
                  ? { siteOrigin: new URL(page).origin }
                  : {}),
              },
            }
          : {}),
      };
    }),
    initialUnansweredPickerQuestions:
      previous?.execution.questions
        .filter(
          (question) =>
            question.status === "detected" &&
            !question.submittedAnswer &&
            !applications.needsYou.answersForQuestions(
              row.id,
              [
                {
                  ...describeForRun(question),
                  prompt: question.prompt,
                },
              ],
              origin,
            ).length,
        )
        .map((question) => ({
          prompt: question.prompt,
          options: question.answerOptions,
        })) ?? [],
    ...(previous?.execution.questionContexts
      ? { initialQuestionContexts: previous.execution.questionContexts }
      : {}),
    ...(previous?.execution.pickerAttempts?.length
      ? {
          initialPickerAttempts: pickerAttemptsAfterAnswers(
            row,
            previous.execution,
          ),
        }
      : {}),
  } satisfies Partial<Parameters<typeof createApplyFormPreparer>[0]>;
}
