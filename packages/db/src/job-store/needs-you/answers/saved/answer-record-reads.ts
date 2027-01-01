import {
  SavedOptionFallbackSchema,
  type CandidateAnswerKind,
  FormAnswerScopeSchema,
  type SavedFormAnswer,
  type FormAnswerScope,
} from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import { toIso } from "../../../shared/to-iso";
import { type Task } from "../../cards/task";
import { answerPreview } from "../../questions/reuse/question-format";

export function createAnswerRecordReads(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  const findAnswerRecord = (
    key: string,
    inputScope: Partial<FormAnswerScope> = {},
  ) => {
    const scope = FormAnswerScopeSchema.parse(inputScope);
    const row = sql(
      `SELECT answer, input, options_json FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ? AND needs_confirmation=0`,
    ).get(key, scope.country, scope.siteOrigin) as
      | { answer: string; input: string; options_json: string }
      | undefined;
    return row ?? null;
  };
  const savedAnswer = (id: number): SavedFormAnswer | null => {
    const row = sql("SELECT * FROM form_answers WHERE id = ?").get(id) as
      | {
          id: number;
          answer_key: string;
          country: string;
          site_origin: string;
          prompt: string;
          answer: string;
          option_fallback_json: string | null;
          kind: CandidateAnswerKind;
          label: string;
          needs_confirmation: number;
          role_families_json: string;
          proof_entry_ids_json: string;
          input: Task["input"];
          options_json: string;
          updated_at: number;
        }
      | undefined;
    return row
      ? {
          id: row.id,
          key: row.answer_key,
          kind: row.kind,
          label: row.label || row.prompt,
          needsConfirmation: row.needs_confirmation === 1,
          roleFamilies: JSON.parse(row.role_families_json) as string[],
          proofEntryIds: JSON.parse(row.proof_entry_ids_json) as string[],
          prompt: row.prompt,
          answer: row.answer,
          optionFallback: row.option_fallback_json
            ? SavedOptionFallbackSchema.parse(
                JSON.parse(row.option_fallback_json) as unknown,
              )
            : null,
          preview: answerPreview(row.input, row.answer),
          scope: { country: row.country, siteOrigin: row.site_origin },
          input: row.input,
          options: JSON.parse(row.options_json) as string[],
          updatedAt: toIso(row.updated_at),
        }
      : null;
  };
  return { findAnswerRecord, savedAnswer };
}
