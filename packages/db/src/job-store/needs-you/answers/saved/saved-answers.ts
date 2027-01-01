import {
  UpsertSavedFormAnswerInputSchema,
  SavedOptionFallbackSchema,
  type CandidateAnswerKind,
  type CandidateReusableAnswer,
  type UpsertSavedFormAnswerInput,
  type SavedFormAnswersQuery,
  type SavedFormAnswerKey,
} from "@nestor/contracts";
import { createNeedsYouStore } from "../../needs-you";
import type { JobStore } from "../../../shared/store";

/** The single reusable-answer bank, also used by Needs you. */
export function createSavedAnswersStore(store: JobStore) {
  const memory = createNeedsYouStore(store, () =>
    store.notify({
      cause: "application",
      stages: ["resume", "applied"],
      ids: null,
      searchId: null,
    }),
  );
  return {
    list: (input: SavedFormAnswersQuery = {}) => memory.listAnswers(input),
    get: (input: SavedFormAnswerKey) => memory.getAnswerByKey(input),
    upsert(input: UpsertSavedFormAnswerInput) {
      return memory.remember(UpsertSavedFormAnswerInputSchema.parse(input));
    },
  };
}

/** Full saved-answer records for the model, retaining their original context. */
export function readSavedApplicationAnswers(
  store: JobStore,
  _kinds?: readonly CandidateAnswerKind[],
  _siteOrigin?: string,
): CandidateReusableAnswer[] {
  void _kinds;
  void _siteOrigin;
  const rows = store
    .sql(
      `SELECT id,kind,label,prompt,answer,country,site_origin,options_json,updated_at,needs_confirmation,role_families_json,proof_entry_ids_json,option_fallback_json,fact_key FROM form_answers ORDER BY id`,
    )
    .all() as Array<{
    id: number;
    kind: CandidateAnswerKind;
    label: string;
    prompt: string;
    answer: string;
    country: string;
    site_origin: string;
    options_json: string;
    updated_at: number;
    needs_confirmation: number;
    option_fallback_json: string | null;
    role_families_json: string;
    proof_entry_ids_json: string;
    fact_key: string | null;
  }>;
  // Previously answered forms identify context for the question. The
  // saved value itself may have been corrected since it was first asked.
  const asked = new Map<
    number,
    { company: string; title: string; askedAt: number }[]
  >();
  const forms = store
    .sql(
      `SELECT DISTINCT f.id AS answerId, j.company, j.title, t.opened_at AS askedAt
     FROM needs_you t
     JOIN application_needs_you l ON l.task_id = t.id
     JOIN applications a ON a.id = l.application_id
     JOIN jobs j ON j.id = a.job_id
     JOIN form_answers f ON (f.answer_key IN (t.answer_key, t.answer_key || '#fact:' || t.fact_key)
       AND f.country = t.country
       AND (f.site_origin = '' OR f.site_origin = t.site_origin)
       AND (f.fact_key IS NULL OR t.fact_key IS NULL OR f.fact_key = t.fact_key))
       -- A form on the same card, in other words, that this answer resolved.
       OR json_extract(l.question_context_json, '$.resolvedByAnswerId') = f.id
     WHERE t.kind = 'question' AND t.answer IS NOT NULL
     ORDER BY t.opened_at DESC, j.company, j.title`,
    )
    .all() as {
    answerId: number;
    company: string;
    title: string;
    askedAt: number;
  }[];
  for (const { answerId, ...form } of forms) {
    const list = asked.get(answerId) ?? [];
    list.push(form);
    asked.set(answerId, list);
  }
  return rows.map((row) => ({
    context: {
      options: JSON.parse(row.options_json) as string[],
      siteOrigin: row.site_origin,
      scope: row.site_origin ? "site" : "global",
      savedAt: row.updated_at,
      givenBy: row.needs_confirmation ? "unconfirmed suggestion" : "person",
      country: row.country,
      // The asking model's name for the fact, with its conditions.
      ...(row.fact_key ? { factKey: row.fact_key } : {}),
      ...(asked.has(row.id) ? { askedBy: asked.get(row.id) } : {}),
    },
    needsConfirmation: row.needs_confirmation === 1,
    id: `form_answer_${row.id}`,
    kind: row.kind,
    label: row.label || row.prompt,
    question: row.prompt,
    answer: row.answer,
    ...(row.country
      ? {
          applicationScope: {
            location: row.country,
            applicationRecordId: null,
            resultId: null,
          },
        }
      : {}),
    optionFallback: row.option_fallback_json
      ? SavedOptionFallbackSchema.parse(
          JSON.parse(row.option_fallback_json) as unknown,
        )
      : null,
    roleFamilies: JSON.parse(row.role_families_json) as string[],
    proofEntryIds: JSON.parse(row.proof_entry_ids_json) as string[],
  }));
}
