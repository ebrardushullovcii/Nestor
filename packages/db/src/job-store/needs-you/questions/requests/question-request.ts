import {
  cleanFormQuestionPrompt,
  RequestNeedsYouInputSchema,
  type RequestNeedsYouInput,
  type RequestNeedsYouResult,
} from "@nestor/contracts";
import { recordObservedUrlsForJob } from "../../../postings/observed-apply-urls";
import { stripSelectPlaceholderSuffix } from "../reuse/question-format";
import type {
  QuestionRequestContext,
  QuestionRequestOptions,
} from "./request-context";
import { usePreviousQuestionAnswer } from "../reuse/previous-question-answer";
import { useRecalledQuestionAnswer } from "../reuse/recalled-question-answer";
import { keyedQuestionForRequest } from "./request-keyed-question";
import { matchEmployerQuestionKey } from "../reuse/request-employer-key";
import { matchAlternativeQuestion } from "./request-alternative-question";
import { prepareRequestedQuestion } from "./request-question-format";
import { commitRequestedQuestion } from "./commit-requested-question";
export function createQuestionRequest(context: QuestionRequestContext) {
  const { store, sql } = context;

  return {
    request(
      input: RequestNeedsYouInput,
      options: QuestionRequestOptions = {},
    ): RequestNeedsYouResult {
      // After a run, duplicates named without a surviving question (the run
      // result allows it) cannot merge: keep the question on its own instead
      // of failing the whole batch. During a run the schema still refuses it.
      const value = RequestNeedsYouInputSchema.parse(
        options.degradeOnConflict &&
          input.consolidateQuestionIds?.length &&
          input.existingQuestionId === undefined
          ? { ...input, consolidateQuestionIds: undefined }
          : input,
      );
      if (value.askReason?.eligibilityContext?.country)
        value.scope.country = value.askReason.eligibilityContext.country;
      const degrade = options.degradeOnConflict === true;
      if (value.kind === "question")
        value.prompt = stripSelectPlaceholderSuffix(
          cleanFormQuestionPrompt(value.prompt) || value.prompt,
        );
      return store.transaction(() => {
        const application = sql(
          "SELECT state, attempt, job_id FROM applications WHERE id = ?",
        ).get(value.applicationId) as
          | { state: string; attempt: number; job_id: number }
          | undefined;
        if (
          !application ||
          application.attempt !== value.attempt ||
          !["running", "needs_you", "ready"].includes(application.state)
        )
          return { status: "stale" };
        if (value.pageUrl || value.blockedUrl) {
          recordObservedUrlsForJob(sql, application.job_id, [
            value.pageUrl,
            value.blockedUrl,
          ]);
        }

        if (
          value.kind === "question" &&
          options.reuseAnswers !== false &&
          !value.consolidateQuestionIds?.length
        ) {
          const previous = usePreviousQuestionAnswer(value, degrade, context);
          if (previous) return previous;
          const saved = useRecalledQuestionAnswer(value, degrade, context);
          if (saved) return saved;
        }

        const run = keyedQuestionForRequest(value, degrade, context);
        matchEmployerQuestionKey(value, run, context);
        matchAlternativeQuestion(value, options, run, context);
        const shouldUpgradeTaskToBoolean = prepareRequestedQuestion(
          value,
          degrade,
          run,
          context,
        );
        return commitRequestedQuestion(
          value,
          run,
          { shouldUpgradeTaskToBoolean, degrade },
          context,
        );
      });
    },
  };
}
