import { isEligibilityConflictConfirmKey } from "@nestor/contracts";
import {
  employerIdentitiesCompatible,
  samePostingForEmployers,
  strictEmployerKey,
} from "./employer-needs-you";
import { extractObservedApplicationTargetUrls } from "../../postings/observed-apply-urls";
import {
  EFFECTIVE_ANSWER,
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
  employerAnswerSourceId,
} from "./employer-answer-edits";
import type { createPriorRoleDecisions } from "./prior-role-decisions";
import type { JobStore } from "../../shared/store";
import type { createQuestionEmployers } from "../questions/question-employers";

export function createEmployerAnswerRecall(context: {
  employerIdentityForApplication: ReturnType<
    typeof createQuestionEmployers
  >["employerIdentityForApplication"];
  sql: JobStore["sql"];
  priorDecisions: ReturnType<typeof createPriorRoleDecisions>;
}) {
  const { employerIdentityForApplication, sql, priorDecisions } = context;

  return {
    /** Dated answers on other roles at this employer. Keep their original
     * context separate from the current form and from reusable answers.
     * Reading history never resolves a question or grants a new permission. */
    earlierEmployerAnswers(applicationId: number, siteOrigin: string) {
      const current = employerIdentityForApplication(applicationId);
      if (!current.strictKey && !current.urls.length) return [];
      // The model's employer question, unless the person narrowed or
      // withdrew it, and any answer the person widened to the employer
      // (its company is compared below like every other row).
      const rows = sql(
        `SELECT DISTINCT t.id AS task_id, j.company, j.title, j.url, j.apply_url,
           a.submission_outcome_json, d.execution_json, d.review_json,
           t.resolved_at, ${EFFECTIVE_ANSWER} AS answer, t.answer AS given,
           e.updated_at AS edited_at, n.field_key, t.answer_key,
           COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt,
           COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS site_origin,
           COALESCE(json_extract(n.question_context_json, '$.country'), t.country) AS country,
           COALESCE(json_extract(n.question_context_json, '$.options'), t.options_json) AS options_json
         FROM needs_you t JOIN application_needs_you n ON n.task_id = t.id
         JOIN applications a ON a.id = n.application_id JOIN jobs j ON j.id = a.job_id
         LEFT JOIN application_details d ON d.application_id = a.id
         ${EMPLOYER_ANSWER_EDIT_JOIN}
         WHERE ${EFFECTIVE_EMPLOYER_SCOPE} = 'employer'
           AND n.application_id <> ?
           AND t.kind = 'question' AND t.input <> 'file'
           AND t.answer_scope = 'employer' AND t.answer IS NOT NULL AND t.resolved_at IS NOT NULL
         ORDER BY t.resolved_at, n.application_id`,
      ).all(applicationId) as Array<{
        task_id: number;
        company: string;
        title: string;
        url: string;
        apply_url: string | null;
        submission_outcome_json: string | null;
        execution_json: string | null;
        review_json: string | null;
        resolved_at: number;
        answer: string;
        given: string;
        edited_at: number | null;
        field_key: string;
        answer_key: string;
        prompt: string;
        site_origin: string;
        country: string;
        options_json: string;
      }>;
      const keys = new Set(current.strictKey ? [current.strictKey] : []);
      return rows.flatMap((row) => {
        const key = strictEmployerKey(row.company);
        const rowUrls = [
          row.apply_url,
          row.url,
          ...extractObservedApplicationTargetUrls({
            executionJson: row.execution_json,
            reviewJson: row.review_json,
            outcomeJson: row.submission_outcome_json,
          }),
        ];
        // The exact form both reached is evidence of the same posting only
        // for one employer: a shared intake never carries Employer A's
        // answer to Employer B.
        const samePostingUrl = samePostingForEmployers(
          { urls: rowUrls, strictKeys: [key] },
          {
            urls: [...current.urls, ...current.observedUrls],
            strictKeys: [current.strictKey],
          },
        );
        if (
          (!samePostingUrl && (!key || !keys.has(key))) ||
          isEligibilityConflictConfirmKey(row.field_key) ||
          isEligibilityConflictConfirmKey(row.answer_key) ||
          !employerIdentitiesCompatible({
            samePostingUrl,
            appStrictKey: key,
            appUrls: [row.apply_url, row.url],
            appSiteOrigin: row.site_origin,
            targetStrictKeys: keys,
            targetUrls: current.urls,
            targetSiteOrigin: siteOrigin,
            requireSameEmployer: true,
          })
        )
          return [];
        return [
          {
            priorRole: { company: row.company, title: row.title },
            // Named as the source when Apply uses it, so the person's list of
            // these answers can show each later role it reached.
            storedFactId: employerAnswerSourceId(row.task_id),
            prompt: row.prompt,
            answer: row.answer,
            options: JSON.parse(row.options_json) as string[],
            country: row.country,
            siteOrigin: row.site_origin,
            savedAt: row.resolved_at,
            ...(row.edited_at !== null && row.answer !== row.given
              ? { correctedAt: row.edited_at }
              : {}),
          },
        ];
      });
    },

    /** Answers the person gave for one other role at this employer, with
     * that original scope. History for the model, never a reusable answer. */
    priorOneRoleAnswers(applicationId: number, siteOrigin: string) {
      return priorDecisions.forApplication(applicationId, siteOrigin);
    },
  };
}
