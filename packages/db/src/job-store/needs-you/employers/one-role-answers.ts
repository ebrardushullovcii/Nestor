import { STEP_PRESSED_ANSWER, UPLOAD_ATTACHED_ANSWER } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { NOT_ELIGIBILITY_CONFLICT_CONFIRM } from "../answers/saved/answer-facts-snapshot";
import {
  EFFECTIVE_ANSWER,
  EFFECTIVE_EMPLOYER_SCOPE,
  EMPLOYER_ANSWER_EDIT_JOIN,
} from "./employer-answer-edits";
import { strictEmployerKey } from "./employer-needs-you";

export type OneRoleRow = {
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

export function readOptions(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && value.every((item) => typeof item === "string"))
      return value;
  } catch {
    // A damaged legacy choice list cannot identify another question.
  }
  return [];
}

/** Every answered question kept to its roles, newest first. */
export function readOneRoleAnswers(
  sql: JobStore["sql"],
  includeApplicationDetails: boolean,
): OneRoleRow[] {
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

/** `strictEmployerKey`, worked out once for each company name. */
export function createEmployerKeyCache() {
  const keys = new Map<string, string | null>();
  return (company: string): string | null => {
    if (keys.has(company)) return keys.get(company)!;
    const key = strictEmployerKey(company);
    keys.set(company, key);
    return key;
  };
}
