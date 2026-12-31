import {
  type CandidateAnswerKind,
  NeedsYouTaskSchema,
  type NeedsYouTask,
} from "@nestor/contracts";
import { toIso } from "../../shared/to-iso";

export type Task = {
  ask_reason_json?: string | null;
  id: number;
  kind: NeedsYouTask["kind"];
  answer_key: string;
  country: string;
  site_origin: string;
  prompt: string;
  prompt_key: string;
  reuse_prompt: number;
  input: NeedsYouTask["input"];
  /** 1: a "choice" row that takes several options (`multi_choice`). */
  multiple?: number;
  options_json: string;
  opened_at: number;
  resolved_at: number | null;
  answer: string | null;
  source_id?: number | null;
  source_label?: string | null;
  source_url?: string | null;
  waiting_company?: string | null;
  waiting_title?: string | null;
  waiting_count?: number | null;
  blocked_url?: string | null;
  page_url?: string | null;
  answer_scope?: string | null;
  question_employer_key?: string | null;
  profile_target?: string | null;
  fact_key?: string | null;
  same_as_task_id?: number | null;
  parked_at?: number | null;
};

export type SavedLookup = {
  option_fallback_json: string | null;
  id: number;
  prompt: string;
  answer: string;
  answer_key: string;
  country: string;
  site_origin: string;
  kind: CandidateAnswerKind;
  input: string;
  options_json: string;
  role_families_json: string;
  proof_entry_ids_json: string;
};

/**
 * A row's answer format. `needs_you` keeps multi_choice as `choice` with
 * `multiple = 1`; `form_answers` stores it as written.
 */
export function inputOf(row: { input: string; multiple?: number }): string {
  return row.multiple === 1 ? "multi_choice" : row.input;
}

/**
 * Effective country or job-conditional eligibility scope for a Needs you task
 * or request. Job-conditional and country-less eligibility questions isolate
 * by fingerprint so different roles or regions never merge onto one card.
 */
export function effectiveTaskCountryScope(
  country: string,
  askReason: NeedsYouTask["askReason"],
  fallbackId?: number,
): string {
  const eligibility = askReason?.eligibilityContext;
  if (eligibility?.jobId != null) {
    return `elig:${eligibility.fingerprint || fallbackId || ""}`;
  }
  if (eligibility?.country) return eligibility.country;
  if (country) return country;
  if (eligibility) {
    return `elig:${eligibility.fingerprint || fallbackId || ""}`;
  }
  return "";
}

export function toTask(row: Task): NeedsYouTask {
  const options: unknown = JSON.parse(row.options_json);
  return NeedsYouTaskSchema.parse({
    ...(row.ask_reason_json
      ? { askReason: JSON.parse(row.ask_reason_json) as unknown }
      : {}),
    id: row.id,
    kind: row.kind,
    key: row.answer_key,
    scope: { country: row.country, siteOrigin: row.site_origin },
    prompt: row.prompt,
    input: inputOf(row),
    options,
    openedAt: toIso(row.opened_at),
    ...(row.blocked_url ? { blockedUrl: row.blocked_url } : {}),
    ...(row.page_url ? { pageUrl: row.page_url } : {}),
    ...(row.source_id != null
      ? {
          source: {
            id: row.source_id,
            label: row.source_label,
            url: row.source_url,
          },
        }
      : {}),
    ...(row.answer_scope ? { answerScope: row.answer_scope } : {}),
    ...(row.profile_target ? { profileTarget: row.profile_target } : {}),
    ...(row.fact_key ? { factKey: row.fact_key } : {}),
    ...(row.same_as_task_id ? { sameAsTaskId: row.same_as_task_id } : {}),
    ...(row.parked_at ? { parkedAt: toIso(row.parked_at) } : {}),
    ...(row.waiting_count && row.waiting_title != null
      ? {
          waitingFor: {
            company: row.waiting_company ?? "",
            title: row.waiting_title,
            count: row.waiting_count,
          },
        }
      : {}),
  });
}
