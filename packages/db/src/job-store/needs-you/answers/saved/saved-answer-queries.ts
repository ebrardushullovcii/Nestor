import {
  SavedFormAnswerKeySchema,
  type SavedFormAnswerKey,
  type CandidateAnswerKind,
  SavedFormAnswersQuerySchema,
  type SavedFormAnswersQuery,
  type SavedFormAnswersPage,
  type SavedFormAnswer,
  type FormAnswerScope,
} from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import { toIso } from "../../../shared/to-iso";
import { type Task } from "../../cards/task";
import { answerPreview } from "../../questions/reuse/question-format";
import { totalCap, selectionFilter } from "../../cards/selection";
import type { createAnswerRecordReads } from "./answer-record-reads";
import type { createTaskReads } from "../../cards/task-reads";

export function createSavedAnswerQueries(context: {
  sql: JobStore["sql"];
  savedAnswer: ReturnType<typeof createAnswerRecordReads>["savedAnswer"];
  counts: ReturnType<typeof createTaskReads>["counts"];
  store: JobStore;
  findAnswerRecord: ReturnType<
    typeof createAnswerRecordReads
  >["findAnswerRecord"];
}) {
  const { sql, savedAnswer, counts, store, findAnswerRecord } = context;

  return {
    /** Original application locations linked to an old answer; no Profile history is inferred. */
    answerApplications(
      answerId: number,
    ): Array<{ jobId: number; location: string }> {
      return sql(`SELECT DISTINCT j.id AS jobId,j.location FROM form_answers f
        JOIN needs_you t ON t.answer_key=f.answer_key AND t.prompt=f.prompt AND t.answer IS NOT NULL
        JOIN application_needs_you n ON n.task_id=t.id
        JOIN applications a ON a.id=n.application_id JOIN jobs j ON j.id=a.job_id
        WHERE f.id=? AND t.country=f.country AND t.site_origin=f.site_origin AND COALESCE(t.answer_scope, '') <> 'employer'`).all(
        answerId,
      ) as Array<{ jobId: number; location: string }>;
    },
    getAnswerByKey(input: SavedFormAnswerKey): SavedFormAnswer | null {
      const { key, scope } = SavedFormAnswerKeySchema.parse(input);
      const row = sql(
        "SELECT id FROM form_answers WHERE answer_key=? AND country=? AND site_origin=?",
      ).get(key, scope.country, scope.siteOrigin) as { id: number } | undefined;
      return row ? savedAnswer(row.id) : null;
    },
    listAnswers(input: SavedFormAnswersQuery = {}): SavedFormAnswersPage {
      const query = SavedFormAnswersQuerySchema.parse(input);
      const countsNow = counts();
      const filter = selectionFilter(store, { tab: "saved", text: query.text });
      const where =
        query.siteScoped === undefined
          ? filter.where
          : `${filter.where} AND site_origin ${query.siteScoped ? "<>" : "="} ''`;
      const { params } = filter;
      const records =
        sql(`SELECT id,answer_key,kind,label,needs_confirmation,prompt,CASE input WHEN 'multi_choice' THEN answer ELSE substr(answer,1,140) END AS preview,country,site_origin,input,options_json,updated_at
        FROM form_answers WHERE ${where} AND (? = 0 OR id < ?) ORDER BY id DESC LIMIT ?`).all(
          ...params,
          query.after,
          query.after,
          query.limit + 1,
        ) as Array<{
          id: number;
          answer_key: string;
          kind: CandidateAnswerKind;
          label: string;
          needs_confirmation: number;
          prompt: string;
          preview: string;
          country: string;
          site_origin: string;
          input: Task["input"];
          options_json: string;
          updated_at: number;
        }>;
      const total =
        query.text || query.siteScoped !== undefined
          ? (
              sql(
                `SELECT count(*) AS n FROM (SELECT id FROM form_answers WHERE ${where} LIMIT ?)`,
              ).get(...params, totalCap + 1) as { n: number }
            ).n
          : countsNow.saved;
      const rows = records.slice(0, query.limit).map((row) => ({
        id: row.id,
        key: row.answer_key,
        kind: row.kind,
        label: row.label || row.prompt,
        needsConfirmation: row.needs_confirmation === 1,
        prompt: row.prompt,
        preview: answerPreview(row.input, row.preview),
        scope: { country: row.country, siteOrigin: row.site_origin },
        input: row.input,
        options: JSON.parse(row.options_json) as string[],
        updatedAt: toIso(row.updated_at),
      }));
      return {
        rows,
        nextCursor: records.length > query.limit ? rows.at(-1)!.id : null,
        total: Math.min(total, totalCap),
        totalCapped: total > totalCap,
      };
    },
    findAnswer: (key: string, scope: Partial<FormAnswerScope> = {}) =>
      findAnswerRecord(key, scope)?.answer ?? null,
  };
}
