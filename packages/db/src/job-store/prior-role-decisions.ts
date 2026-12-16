/**
 * Answers the person gave for one role only (no saved answer, no employer
 * scope, or an employer answer they narrowed to its roles). They stay with
 * those roles: nothing here resolves a question or reuses an answer. When a
 * question returns, the person and Apply's model see the earlier decision
 * with its original scope, so neither has to decide blind.
 */
import {
  STEP_PRESSED_ANSWER,
  UPLOAD_ATTACHED_ANSWER,
  type NeedsYouPriorDecision,
} from "@nestor/contracts";
import { NOT_ELIGIBILITY_CONFLICT_CONFIRM } from "./answer-recheck";
import {
  EFFECTIVE_ANSWER,
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
} from "./employer-answer-edits";
import {
  employerIdentitiesCompatible,
  strictEmployerKey,
} from "./employer-needs-you";
import type { JobStore } from "./job-store";
import { toIso } from "./job-list";

type OneRoleRow = {
  task_id: number;
  application_id: number;
  company: string;
  title: string;
  url: string;
  apply_url: string | null;
  answer_key: string;
  prompt_key: string;
  fact_key: string;
  input: string;
  multiple: number;
  resolved_at: number;
  answer: string;
  given: string;
  edited_at: number | null;
  prompt: string;
  site_origin: string;
  country: string;
  options_json: string;
};

/** The open question a card shows, with the employers and choices of its forms. */
export type PriorDecisionTarget = {
  id: number;
  answer_key: string;
  prompt_key: string;
  fact_key?: string | null;
  input: string;
  multiple?: number;
  options_json: string;
  /** The waiting forms: their employer and the choices each recorded. */
  fields: ReadonlyArray<{ company: string; options_json?: string | null }>;
};

// An identical list this long is the employer's own wording for one
// question. A short list (Yes/No) is shared by unrelated questions.
const EMPLOYER_CHOICES_MIN = 3;

export function createPriorRoleDecisions(store: JobStore) {
  const { sql } = store;

  /** Every answered question kept to its roles, newest first. */
  function oneRoleAnswers(): OneRoleRow[] {
    return sql(
      `SELECT t.id AS task_id, n.application_id, j.company, j.title, j.url, j.apply_url,
         t.answer_key, t.prompt_key, COALESCE(t.fact_key, '') AS fact_key,
         t.input, COALESCE(t.multiple, 0) AS multiple, t.resolved_at,
         ${EFFECTIVE_ANSWER} AS answer, t.answer AS given, e.updated_at AS edited_at,
         COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt,
         COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS site_origin,
         COALESCE(json_extract(n.question_context_json, '$.country'), t.country) AS country,
         COALESCE(json_extract(n.question_context_json, '$.options'), t.options_json) AS options_json
       FROM needs_you t JOIN application_needs_you n ON n.task_id = t.id
       JOIN applications a ON a.id = n.application_id JOIN jobs j ON j.id = a.job_id
       ${EMPLOYER_ANSWER_EDIT_JOIN}
       WHERE t.kind = 'question' AND t.input <> 'file'
         AND NOT EXISTS (SELECT 1 FROM forgotten_form_answer_sources w WHERE w.task_id=t.id)
         AND t.answer IS NOT NULL AND t.resolved_at IS NOT NULL
         AND t.answer NOT IN (?, ?)
         AND ${NOT_ELIGIBILITY_CONFLICT_CONFIRM}
         AND (
           (COALESCE(t.answer_scope, '') = '' AND NOT EXISTS (
             SELECT 1 FROM form_answers f WHERE f.answer_key = t.answer_key
               AND f.country = t.country AND f.site_origin IN (t.site_origin, '')))
           OR (t.answer_scope = 'employer' AND ${EFFECTIVE_EMPLOYER_SCOPE} = 'role')
         )
       ORDER BY t.resolved_at DESC, t.id, n.application_id`,
    ).all(STEP_PRESSED_ANSWER, UPLOAD_ATTACHED_ANSWER) as OneRoleRow[];
  }

  const sameChoices = (a: string, b: string) => {
    const left = JSON.parse(a) as string[];
    const right = JSON.parse(b) as string[];
    return (
      left.length >= EMPLOYER_CHOICES_MIN &&
      left.length === right.length &&
      left.every((option, index) => option === right[index])
    );
  };

  return {
    /**
     * For Apply: the one-role answers on other roles at this employer, with
     * their original scope. They are dated context, never a reusable answer.
     */
    forApplication(applicationId: number, siteOrigin: string) {
      const row = sql(
        `SELECT j.company, j.url, j.apply_url FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?`,
      ).get(applicationId) as
        | { company: string; url: string; apply_url: string | null }
        | undefined;
      const strictKey = row ? strictEmployerKey(row.company) : null;
      if (!row || !strictKey) return [];
      const urls = [row.apply_url, row.url];
      const own = new Set(
        (
          sql(`SELECT task_id FROM application_needs_you WHERE application_id = ?`).all(
            applicationId,
          ) as { task_id: number }[]
        ).map((link) => link.task_id),
      );
      const seen = new Set<string>();
      return oneRoleAnswers()
        .filter((answer) => {
          if (own.has(answer.task_id)) return false;
          const key = strictEmployerKey(answer.company);
          if (key !== strictKey) return false;
          const role = JSON.stringify([answer.task_id, answer.company, answer.title]);
          if (seen.has(role)) return false;
          seen.add(role);
          return employerIdentitiesCompatible({
            appStrictKey: key,
            appUrls: [answer.apply_url, answer.url],
            appSiteOrigin: answer.site_origin,
            targetStrictKeys: new Set([strictKey]),
            targetUrls: urls,
            targetSiteOrigin: siteOrigin,
            requireSameEmployer: true,
          });
        })
        .reverse()
        .map((answer) => ({
          scope: "one_role_only" as const,
          priorRole: { company: answer.company, title: answer.title },
          prompt: answer.prompt,
          answer: answer.answer,
          options: JSON.parse(answer.options_json) as string[],
          country: answer.country,
          siteOrigin: answer.site_origin,
          savedAt: answer.resolved_at,
          ...(answer.edited_at !== null && answer.answer !== answer.given
            ? { correctedAt: answer.edited_at }
            : {}),
        }));
    },

    /**
     * For Needs you: each open question's earlier one-role answers to the
     * same question or fact, or to the same employer's identical choices.
     */
    forQuestions(
      targets: readonly PriorDecisionTarget[],
    ): Map<number, NeedsYouPriorDecision[]> {
      const result = new Map<number, NeedsYouPriorDecision[]>();
      const questions = targets.filter((target) => target.input !== "file");
      if (!questions.length) return result;
      const answers = oneRoleAnswers();
      if (!answers.length) return result;
      for (const target of questions) {
        const employers = new Set(
          target.fields.flatMap((field) => strictEmployerKey(field.company) ?? []),
        );
        const choices = new Set([
          target.options_json,
          ...target.fields.flatMap((field) => field.options_json ?? []),
        ]);
        const byTask = new Map<number, NeedsYouPriorDecision>();
        for (const answer of answers) {
          const match =
            answer.answer_key === target.answer_key ||
            (!!answer.prompt_key && answer.prompt_key === target.prompt_key)
              ? "same_question"
              : answer.fact_key && answer.fact_key === target.fact_key
                ? "same_fact"
                : answer.input === target.input &&
                    answer.multiple === (target.multiple ?? 0) &&
                    employers.has(strictEmployerKey(answer.company) ?? "") &&
                    [...choices].some((options) =>
                      sameChoices(answer.options_json, options),
                    )
                  ? "same_employer_choices"
                  : null;
          if (!match) continue;
          const role = {
            applicationId: answer.application_id,
            company: answer.company,
            title: answer.title,
          };
          const existing = byTask.get(answer.task_id);
          if (existing) {
            if (!existing.roles.some((r) => r.applicationId === role.applicationId))
              existing.roles.push(role);
            continue;
          }
          byTask.set(answer.task_id, {
            taskId: answer.task_id,
            scope: "one_role_only",
            match,
            roles: [role],
            prompt: answer.prompt,
            answer: answer.answer,
            options: JSON.parse(answer.options_json) as string[],
            resolvedAt: toIso(answer.resolved_at),
          });
        }
        if (byTask.size) result.set(target.id, [...byTask.values()]);
      }
      return result;
    },
  };
}
