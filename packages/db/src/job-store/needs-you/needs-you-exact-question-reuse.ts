import {
  normalizeFormQuestionPrompt,
  savedQuestionMatches,
  type NeedsYouTask,
} from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import { type Task, type SavedLookup, inputOf, toTask } from "./needs-you-task";
import { SHARED_ANSWER_TARGET } from "./needs-you-card-queries";
import {
  uniquePromptAnswer,
  compatibleYesNoFormat,
  validateAnswer,
} from "./needs-you-question-format";
import type { createQuestionResolution } from "./needs-you-question-resolution";
import type { createQuestionEmployers } from "./needs-you-question-employers";
import type { createWaitingTarget } from "./needs-you-waiting-target";
import type { ApplicationEmployerIdentity } from "./needs-you-question-employers";

export function createExactQuestionReuse(context: {
  resolve: ReturnType<typeof createQuestionResolution>["resolve"];
  sql: JobStore["sql"];
  taskEmployerCompatible: ReturnType<
    typeof createQuestionEmployers
  >["taskEmployerCompatible"];
  uniqueWaitingTarget: ReturnType<
    typeof createWaitingTarget
  >["uniqueWaitingTarget"];
}) {
  const { resolve, sql, taskEmployerCompatible, uniqueWaitingTarget } = context;

  function resolveMatching(
    key: string,
    prompt: string,
    country: string,
    origin: string,
    answer: string,
    answerId: number | undefined,
    exactKeyOnly = false,
    sourceEmployer?: ApplicationEmployerIdentity | null,
    resolveMatch = resolve,
  ): number {
    // Application-model handoffs carry an ask reason and opt out of legacy
    // prompt reuse. The next application run decides what a saved fact answers.
    const waiting = sql(
      `SELECT * FROM needs_you t WHERE kind='question' AND resolved_at IS NULL AND country=? AND site_origin=?
        AND ${SHARED_ANSWER_TARGET}
        AND COALESCE(answer_scope, '') <> 'employer'
        AND (reuse_prompt=1 OR ask_reason_json IS NULL)`,
    ).all(country, origin) as Task[];
    return waiting.reduce((queued, task) => {
      if (
        origin &&
        sourceEmployer &&
        !taskEmployerCompatible(task, sourceEmployer, origin)
      )
        return queued;
      if (
        task.answer_key !== key &&
        (exactKeyOnly ||
          !(
            task.reuse_prompt === 1 &&
            savedQuestionMatches(prompt, task.prompt, answer)
          ))
      )
        return queued;
      if (
        task.reuse_prompt === 1 &&
        (!uniqueWaitingTarget(task, prompt, answer) ||
          !uniquePromptAnswer(
            sql(
              "SELECT * FROM form_answers WHERE country=? AND site_origin=? AND needs_confirmation=0",
            ).all(country, origin) as SavedLookup[],
            task.prompt,
          ))
      )
        return queued;
      let fitted: string;
      try {
        fitted = validateAnswer(task, answer);
      } catch {
        return queued;
      }
      return queued + resolveMatch(task, fitted, "reuse", answerId);
    }, 0);
  }

  function resolveSameEmployerExactPrompt(
    task: Task,
    sourceEmployer: ApplicationEmployerIdentity,
    answer: string,
    resolveMatch: typeof resolve,
  ): number {
    const targetPrompt = normalizeFormQuestionPrompt(task.prompt);
    if (!targetPrompt) return 0;
    const targetEligibilityCountry =
      toTask(task).askReason?.eligibilityContext?.country ?? null;
    const waiting = sql(
      `SELECT * FROM needs_you t
       WHERE id <> ? AND kind = 'question' AND reuse_prompt = 1
         AND ${SHARED_ANSWER_TARGET}
         AND resolved_at IS NULL AND COALESCE(answer_scope, '') <> 'employer' AND country = ?`,
    ).all(task.id, task.country) as Task[];
    return waiting.reduce((queued, candidate) => {
      if (
        inputOf(candidate) !== inputOf(task) &&
        !compatibleYesNoFormat(candidate, {
          input: inputOf(task) as NeedsYouTask["input"],
          options: JSON.parse(task.options_json) as string[],
        })
      )
        return queued;
      if (normalizeFormQuestionPrompt(candidate.prompt) !== targetPrompt)
        return queued;
      const candidateEligibilityCountry =
        toTask(candidate).askReason?.eligibilityContext?.country ?? null;
      if (candidateEligibilityCountry !== targetEligibilityCountry)
        return queued;
      if (
        !taskEmployerCompatible(
          candidate,
          sourceEmployer,
          task.site_origin,
          true,
        )
      )
        return queued;
      if (!uniqueWaitingTarget(candidate, task.prompt, answer)) return queued;
      let fitted: string;
      try {
        fitted = validateAnswer(candidate, answer);
      } catch {
        return queued;
      }
      return queued + resolveMatch(candidate, fitted, "reuse");
    }, 0);
  }
  return { resolveMatching, resolveSameEmployerExactPrompt };
}
