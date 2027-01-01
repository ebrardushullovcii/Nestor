import {
  normalizeFormQuestionPrompt,
  savedQuestionMatches,
  type NeedsYouTask,
} from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import { type Task, type SavedLookup, inputOf, toTask } from "../../cards/task";
import { SHARED_ANSWER_TARGET } from "../../cards/card-queries";
import {
  uniquePromptAnswer,
  compatibleYesNoFormat,
  validateAnswer,
} from "./question-format";
import type { createQuestionResolution } from "../question-resolution";
import type { createQuestionEmployers } from "../question-employers";
import type { createWaitingTarget } from "../requests/waiting-target";
import type { ApplicationEmployerIdentity } from "../question-employers";

/** The answer as this question's control takes it; null when it doesn't fit. */
function fitAnswer(task: Task, answer: string): string | null {
  try {
    return validateAnswer(task, answer);
  } catch {
    return null;
  }
}

const asksInSameFormat = (candidate: Task, task: Task): boolean =>
  inputOf(candidate) === inputOf(task) ||
  compatibleYesNoFormat(candidate, {
    input: inputOf(task) as NeedsYouTask["input"],
    options: JSON.parse(task.options_json) as string[],
  });

export function createExactQuestionReuse(context: {
  resolve: ReturnType<typeof createQuestionResolution>["resolve"];
  sql: JobStore["sql"];
  taskEmployerCompatible: ReturnType<
    typeof createQuestionEmployers
  >["taskEmployerCompatible"];
  soleEmployerIdentityForTask: ReturnType<
    typeof createQuestionEmployers
  >["soleEmployerIdentityForTask"];
  uniqueWaitingTarget: ReturnType<
    typeof createWaitingTarget
  >["uniqueWaitingTarget"];
}) {
  const {
    resolve,
    sql,
    taskEmployerCompatible,
    soleEmployerIdentityForTask,
    uniqueWaitingTarget,
  } = context;

  function resolveMatching(
    {
      key,
      prompt,
      country,
      siteOrigin: origin,
      answer,
      answerId,
      exactKeyOnly = false,
      sourceEmployer,
    }: {
      key: string;
      prompt: string;
      country: string;
      siteOrigin: string;
      answer: string;
      answerId?: number;
      exactKeyOnly?: boolean;
      sourceEmployer?: ApplicationEmployerIdentity | null;
    },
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
      const fitted = fitAnswer(task, answer);
      return fitted === null
        ? queued
        : queued + resolveMatch(task, fitted, "reuse", answerId);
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
      if (!asksInSameFormat(candidate, task)) return queued;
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
      const fitted = fitAnswer(candidate, answer);
      return fitted === null
        ? queued
        : queued + resolveMatch(candidate, fitted, "reuse");
    }, 0);
  }

  /** The other waiting questions an answer settles word for word: this very question, and the same prompt at the same employer. */
  function resolveExactMatches(
    task: Task,
    answer: string,
    resolveMatch: typeof resolve,
  ): number {
    if (task.reuse_prompt !== 1 || toTask(task).askReason?.eligibilityContext)
      return 0;
    const employer = soleEmployerIdentityForTask(task.id);
    const queued = resolveMatching(
      {
        key: task.answer_key,
        prompt: task.prompt,
        country: task.country,
        siteOrigin: task.site_origin,
        answer,
        exactKeyOnly: true,
        sourceEmployer: employer,
      },
      resolveMatch,
    );
    return employer
      ? queued +
          resolveSameEmployerExactPrompt(task, employer, answer, resolveMatch)
      : queued;
  }
  return { resolveMatching, resolveExactMatches };
}
