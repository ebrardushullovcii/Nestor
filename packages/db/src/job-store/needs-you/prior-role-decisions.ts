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
  samePostingForEmployers,
  strictEmployerKey,
} from "./employer-needs-you";

import { extractObservedApplicationTargetUrls } from "../postings/observed-apply-urls";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { isSpecificApplyUrl, normalizeUrl } from "../postings/urls";

type OneRoleRow = {
  task_id: number;
  application_id: number;
  company: string;
  title: string;
  url: string;
  apply_url: string | null;
  submission_outcome_json: string | null;
  execution_json: string | null;
  review_json: string | null;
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

function readOptions(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && value.every((item) => typeof item === "string"))
      return value;
  } catch {
    // A damaged legacy choice list cannot identify another question.
  }
  return [];
}

export function createPriorRoleDecisions(store: JobStore) {
  const { sql } = store;

  /** Every answered question kept to its roles, newest first. */
  function oneRoleAnswers(includeApplicationDetails = true): OneRoleRow[] {
    const detailColumns = includeApplicationDetails
      ? "a.submission_outcome_json, d.execution_json, d.review_json,"
      : "NULL AS submission_outcome_json, NULL AS execution_json, NULL AS review_json,";
    const detailJoin = includeApplicationDetails
      ? "LEFT JOIN application_details d ON d.application_id = a.id"
      : "";
    return sql(
      `SELECT t.id AS task_id, n.application_id, j.company, j.title, j.url, j.apply_url,
         ${detailColumns}
         t.answer_key, t.prompt_key, COALESCE(t.fact_key, '') AS fact_key,
         t.input, COALESCE(t.multiple, 0) AS multiple, t.resolved_at,
         ${EFFECTIVE_ANSWER} AS answer, t.answer AS given, e.updated_at AS edited_at,
         COALESCE(json_extract(n.question_context_json, '$.prompt'), t.prompt) AS prompt,
         COALESCE(json_extract(n.question_context_json, '$.siteOrigin'), t.site_origin) AS site_origin,
         COALESCE(json_extract(n.question_context_json, '$.country'), t.country) AS country,
         COALESCE(json_extract(n.question_context_json, '$.options'), t.options_json) AS options_json
       FROM needs_you t JOIN application_needs_you n ON n.task_id = t.id
       JOIN applications a ON a.id = n.application_id JOIN jobs j ON j.id = a.job_id
       ${detailJoin}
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

  type TargetUrlFingerprint = {
    host: string;
    literalSegments: string[];
  };

  const buildTargetFingerprints = (
    urls: readonly (string | null | undefined)[],
  ): TargetUrlFingerprint[] => {
    const seen = new Set<string>();
    const result: TargetUrlFingerprint[] = [];
    for (const raw of urls) {
      const trimmed = raw?.trim();
      if (!trimmed || !isSpecificApplyUrl(trimmed)) continue;
      const norm = normalizeUrl(trimmed);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      const qIdx = norm.indexOf("?");
      const hIdx = norm.indexOf("#");
      const end =
        qIdx >= 0 && hIdx >= 0
          ? Math.min(qIdx, hIdx)
          : qIdx >= 0
            ? qIdx
            : hIdx >= 0
              ? hIdx
              : norm.length;
      const hostAndPath = norm.slice(0, end);
      const slash = hostAndPath.indexOf("/");
      const host = (
        slash >= 0 ? hostAndPath.slice(0, slash) : hostAndPath
      ).toLowerCase();
      if (!host) continue;
      const pathPart = slash >= 0 ? hostAndPath.slice(slash + 1) : "";
      const literalSegments = pathPart
        .split("/")
        .filter((seg) => seg.length > 0 && !seg.includes("%"))
        .map((seg) => seg.toLowerCase());
      result.push({ host, literalSegments });
    }
    return result;
  };

  const mayContainTargetUrl = (
    raw: string | null,
    fingerprints: readonly TargetUrlFingerprint[],
  ): boolean => {
    if (!raw || fingerprints.length === 0) return false;
    if (raw.includes("\\u")) return true;
    // URL parsing can decode a host, canonicalize an IP or port, and
    // map Unicode labels to ASCII. In those cases use the full matcher.
    if (raw.includes("%") || /\P{ASCII}/u.test(raw)) return true;
    const lower = raw.toLowerCase();
    for (const fp of fingerprints) {
      if (
        fp.host.includes("xn--") ||
        fp.host.includes(":") ||
        /^\d+\./u.test(fp.host)
      )
        return true;
      if (!lower.includes(fp.host)) continue;
      let allMatch = true;
      for (const seg of fp.literalSegments) {
        if (!lower.includes(seg)) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) return true;
    }
    return false;
  };

  return {
    /**
     * For Apply: the one-role answers on other roles at this employer, with
     * their original scope. They are dated context, never a reusable answer.
     */
    forApplication(applicationId: number, siteOrigin: string) {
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
      const companyKeyCache = new Map<string, string | null>();
      const getStrictKey = (company: string): string | null => {
        if (companyKeyCache.has(company)) return companyKeyCache.get(company)!;
        const computed = strictEmployerKey(company);
        companyKeyCache.set(company, computed);
        return computed;
      };
      return oneRoleAnswers(true)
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
      const answers = oneRoleAnswers(false);
      if (!answers.length) return result;

      type IndexedAnswer = {
        index: number;
        row: OneRoleRow;
        parsedOptions: string[];
      };

      const optionsCache = new Map<
        string,
        { parsed: string[]; canonical: string | null }
      >();
      const parseOptions = (raw: string) => {
        const cached = optionsCache.get(raw);
        if (cached) return cached;
        const parsed = readOptions(raw);
        const entry = {
          parsed,
          canonical:
            parsed.length >= EMPLOYER_CHOICES_MIN
              ? JSON.stringify(parsed)
              : null,
        };
        optionsCache.set(raw, entry);
        return entry;
      };

      const companyKeyCache = new Map<string, string | null>();
      const getStrictKey = (company: string): string | null => {
        if (companyKeyCache.has(company)) return companyKeyCache.get(company)!;
        const computed = strictEmployerKey(company);
        companyKeyCache.set(company, computed);
        return computed;
      };

      const byAnswerKey = new Map<string, IndexedAnswer[]>();
      const byPromptKey = new Map<string, IndexedAnswer[]>();
      const byFactKey = new Map<string, IndexedAnswer[]>();
      const byEmployerChoices = new Map<string, IndexedAnswer[]>();
      const pushTo = (
        map: Map<string, IndexedAnswer[]>,
        key: string,
        item: IndexedAnswer,
      ) => {
        const list = map.get(key);
        if (list) list.push(item);
        else map.set(key, [item]);
      };

      for (let index = 0; index < answers.length; index += 1) {
        const row = answers[index]!;
        const { parsed: parsedOptions, canonical } = parseOptions(
          row.options_json,
        );
        const item: IndexedAnswer = { index, row, parsedOptions };
        pushTo(byAnswerKey, row.answer_key, item);
        if (row.prompt_key) pushTo(byPromptKey, row.prompt_key, item);
        if (row.fact_key) pushTo(byFactKey, row.fact_key, item);
        if (canonical !== null) {
          const employerKey = getStrictKey(row.company);
          if (employerKey) {
            pushTo(
              byEmployerChoices,
              `${row.input}\0${row.multiple}\0${employerKey}\0${canonical}`,
              item,
            );
          }
        }
      }

      const matchRank: Record<NeedsYouPriorDecision["match"], number> = {
        same_question: 3,
        same_fact: 2,
        same_employer_choices: 1,
      };

      for (const target of questions) {
        const matched = new Map<
          number,
          { item: IndexedAnswer; match: NeedsYouPriorDecision["match"] }
        >();
        const recordMatches = (
          items: readonly IndexedAnswer[] | undefined,
          match: NeedsYouPriorDecision["match"],
        ) => {
          if (!items) return;
          const rank = matchRank[match];
          for (const item of items) {
            const existing = matched.get(item.index);
            if (!existing || rank > matchRank[existing.match]) {
              matched.set(item.index, { item, match });
            }
          }
        };

        recordMatches(byAnswerKey.get(target.answer_key), "same_question");
        if (target.prompt_key) {
          recordMatches(byPromptKey.get(target.prompt_key), "same_question");
        }
        if (target.fact_key) {
          recordMatches(byFactKey.get(target.fact_key), "same_fact");
        }

        const employers = new Set<string>();
        for (const field of target.fields) {
          const key = getStrictKey(field.company);
          if (key) employers.add(key);
        }
        if (employers.size > 0) {
          const canonicalChoices = new Set<string>();
          const addChoice = (raw: string | null | undefined) => {
            if (!raw) return;
            const { canonical } = parseOptions(raw);
            if (canonical !== null) canonicalChoices.add(canonical);
          };
          addChoice(target.options_json);
          for (const field of target.fields) addChoice(field.options_json);
          const multiple = target.multiple ?? 0;
          for (const employerKey of employers) {
            for (const canonical of canonicalChoices) {
              recordMatches(
                byEmployerChoices.get(
                  `${target.input}\0${multiple}\0${employerKey}\0${canonical}`,
                ),
                "same_employer_choices",
              );
            }
          }
        }

        if (matched.size === 0) continue;
        const ordered = [...matched.values()].sort(
          (left, right) => left.item.index - right.item.index,
        );
        const byTask = new Map<number, NeedsYouPriorDecision>();
        for (const { item, match } of ordered) {
          const answer = item.row;
          const role = {
            applicationId: answer.application_id,
            company: answer.company,
            title: answer.title,
          };
          const existing = byTask.get(answer.task_id);
          if (existing) {
            if (
              !existing.roles.some(
                (r) => r.applicationId === role.applicationId,
              )
            )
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
            options: [...item.parsedOptions],
            resolvedAt: toIso(answer.resolved_at),
          });
        }
        if (byTask.size) result.set(target.id, [...byTask.values()]);
      }
      return result;
    },
  };
}
