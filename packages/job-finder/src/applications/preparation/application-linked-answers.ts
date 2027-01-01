import {
  isEligibilityConflictConfirmKey,
  type ApplicationRow,
  type ApplyExecutionResult,
  type JobDetail,
} from "@nestor/contracts";
import type { readSavedApplicationAnswers } from "@nestor/db/applications";
import { type ApplicationStore } from "@nestor/db/applications";
import { toKnownFormAnswer } from "../../applying/review/application-form-questions";

export function readApplicationLinkedAnswers(state: {
  applications: ApplicationStore;
  row: ApplicationRow;
  previousQuestions: Map<string, ApplyExecutionResult["questions"][number]>;
  job: JobDetail;
  savedAnswers: ReturnType<typeof readSavedApplicationAnswers>;
}) {
  const { applications, row, previousQuestions, job, savedAnswers } = state;

  const readLinkedAnswers = () => {
    const localAnswers = [];
    const earlierQuestionAnswers = [];
    for (const field of applications.needsYou.answeredFields(row.id)) {
      if (isEligibilityConflictConfirmKey(field.fieldKey)) continue;
      const question = previousQuestions.get(field.fieldKey);
      const { prompt, answer, options, siteOrigin, country, savedAt } = field;
      if (field.withdrawnAt !== undefined) {
        // The person withdrew it from later forms. Keep it as dated
        // history so the model knows it was given and withdrawn.
        earlierQuestionAnswers.push({
          prompt,
          answer,
          options,
          siteOrigin,
          country,
          savedAt,
          withdrawnAt: field.withdrawnAt,
        });
        continue;
      }
      if (!field.scoped && !question && !field.eligibilityKind) {
        // A later attempt can lose the field. Preserve the dated response
        // as history without inventing a binding, site or jurisdiction.
        earlierQuestionAnswers.push({
          prompt,
          answer,
          options,
          siteOrigin,
          country,
          savedAt,
          ...(field.correctedAt !== undefined
            ? { correctedAt: field.correctedAt }
            : {}),
        });
        continue;
      }
      localAnswers.push({
        ...toKnownFormAnswer(
          {
            id: `${row.id}_${field.fieldKey}`,
            prompt,
            answer,
            local: true,
          },
          question ?? { kind: field.eligibilityKind ?? "other" },
          job.location,
          row.id,
        ),
        context: {
          options: question?.answerOptions ?? options,
          ...(question?.description
            ? { formContext: question.description }
            : {}),
          siteOrigin,
          country,
          savedAt: field.correctedAt ?? savedAt,
          company: job.company,
          givenBy: "person",
        },
      });
    }
    return { localAnswers, earlierQuestionAnswers };
  };
  // Apply and its document writer start with the same application-local
  // facts. The live reader below refreshes them from the durable links.
  const { localAnswers, earlierQuestionAnswers } = readLinkedAnswers();
  const initialAnswers = [...savedAnswers, ...localAnswers];
  return { readLinkedAnswers, initialAnswers, earlierQuestionAnswers };
}
