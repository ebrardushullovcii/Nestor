/**
 * Answers the person gave for one role only (no saved answer, no employer
 * scope, or an employer answer they narrowed to its roles). They stay with
 * those roles: nothing here resolves a question or reuses an answer. When a
 * question returns, the person and Apply's model see the earlier decision
 * with its original scope, so neither has to decide blind.
 */
import { extractObservedApplicationTargetUrls } from "../../postings/observed-apply-urls";
import type { JobStore } from "../../shared/store";
import {
  employerIdentitiesCompatible,
  samePostingForEmployers,
  strictEmployerKey,
} from "./employer-needs-you";
import {
  createEmployerKeyCache,
  readOneRoleAnswers,
  readOptions,
} from "./one-role-answers";
import {
  buildTargetFingerprints,
  mayContainTargetUrl,
} from "./posting-url-fingerprints";
import {
  priorDecisionsForQuestions,
  type PriorDecisionTarget,
} from "./prior-decisions-for-questions";

/**
 * For Apply: the one-role answers on other roles at this employer, with
 * their original scope. They are dated context, never a reusable answer.
 */
function priorDecisionsForApplication(
  sql: JobStore["sql"],
  applicationId: number,
  siteOrigin: string,
) {
  const row = sql(
    `SELECT j.company, j.url, j.apply_url, a.submission_outcome_json,
                d.execution_json, d.review_json
         FROM applications a
         JOIN jobs j ON j.id = a.job_id
         LEFT JOIN application_details d ON d.application_id = a.id
         WHERE a.id = ?`,
  ).get(applicationId) as
    | {
        company: string;
        url: string;
        apply_url: string | null;
        submission_outcome_json: string | null;
        execution_json: string | null;
        review_json: string | null;
      }
    | undefined;
  if (!row) return [];
  const strictKey = strictEmployerKey(row.company);
  const urls = [
    row.apply_url,
    row.url,
    ...extractObservedApplicationTargetUrls({
      executionJson: row.execution_json,
      reviewJson: row.review_json,
      outcomeJson: row.submission_outcome_json,
    }),
  ];
  if (!strictKey && !urls.filter(Boolean).length) return [];
  const targetFingerprints = buildTargetFingerprints(urls);
  const own = new Set(
    (
      sql(
        `SELECT task_id FROM application_needs_you WHERE application_id = ?`,
      ).all(applicationId) as { task_id: number }[]
    ).map((link) => link.task_id),
  );
  const seen = new Set<string>();
  const targetStrictKeys = new Set(strictKey ? [strictKey] : []);
  const getStrictKey = createEmployerKeyCache();
  return readOneRoleAnswers(sql, true)
    .filter((answer) => {
      if (own.has(answer.task_id)) return false;
      const key = getStrictKey(answer.company);
      const compatible = (samePostingUrl: boolean) =>
        employerIdentitiesCompatible({
          samePostingUrl,
          appStrictKey: key,
          appUrls: [answer.apply_url, answer.url],
          appSiteOrigin: answer.site_origin,
          targetStrictKeys,
          targetUrls: [row.apply_url, row.url],
          targetSiteOrigin: siteOrigin,
          requireSameEmployer: true,
        });
      // Equal names still need the existing origin and tenant checks.
      // An exact observed form can establish identity if those fail.
      const sameEmployer = !!strictKey && key === strictKey;
      let accepted = sameEmployer && compatible(false);
      if (!accepted) {
        const needObservedUrls =
          mayContainTargetUrl(answer.execution_json, targetFingerprints) ||
          mayContainTargetUrl(answer.review_json, targetFingerprints) ||
          mayContainTargetUrl(
            answer.submission_outcome_json,
            targetFingerprints,
          );
        const answerUrls = needObservedUrls
          ? [
              answer.apply_url,
              answer.url,
              ...extractObservedApplicationTargetUrls({
                executionJson: answer.execution_json,
                reviewJson: answer.review_json,
                outcomeJson: answer.submission_outcome_json,
              }),
            ]
          : [answer.apply_url, answer.url];
        // A shared form shows the same posting only for one employer: an
        // agency or regional intake never carries another company's
        // decision here.
        const samePostingUrl =
          targetFingerprints.length > 0 &&
          (needObservedUrls ||
            mayContainTargetUrl(answer.apply_url, targetFingerprints) ||
            mayContainTargetUrl(answer.url, targetFingerprints)) &&
          samePostingForEmployers(
            { urls: answerUrls, strictKeys: [key] },
            { urls, strictKeys: [strictKey] },
          );
        if (!samePostingUrl && !sameEmployer) return false;
        accepted = samePostingUrl && compatible(true);
      }
      // The first link matching the employer or posting owns this role,
      // even when its origin makes the answer incompatible.
      const role = JSON.stringify([
        answer.task_id,
        answer.company,
        answer.title,
      ]);
      if (seen.has(role)) return false;
      seen.add(role);
      return accepted;
    })
    .reverse()
    .map((answer) => ({
      scope: "one_role_only" as const,
      priorRole: { company: answer.company, title: answer.title },
      prompt: answer.prompt,
      answer: answer.answer,
      options: readOptions(answer.options_json),
      country: answer.country,
      siteOrigin: answer.site_origin,
      savedAt: answer.resolved_at,
      ...(answer.edited_at !== null && answer.answer !== answer.given
        ? { correctedAt: answer.edited_at }
        : {}),
    }));
}

export function createPriorRoleDecisions(store: JobStore) {
  const { sql } = store;
  return {
    forApplication: (applicationId: number, siteOrigin: string) =>
      priorDecisionsForApplication(sql, applicationId, siteOrigin),
    forQuestions: (targets: readonly PriorDecisionTarget[]) =>
      priorDecisionsForQuestions(sql, targets),
  };
}
