import type { createNeedsYouBulk } from "../../workbench/workbench";
import {
  FormAnswerScopeSchema,
  SaveFormAnswerInputSchema,
  ForgetFormAnswersInputSchema,
  type SaveFormAnswerInput,
  type ForgetFormAnswersInput,
  type FormAnswerScope,
} from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import { type Task } from "../../cards/task";
import { validateAnswer } from "../../questions/reuse/question-format";
import { matchText } from "../../cards/selection";

import type { createAnswerRecords } from "./answer-records";
import type { createExactQuestionReuse } from "../../questions/reuse/exact-question-reuse";
import { ensureFactsSnapshot } from "./answer-facts-snapshot";
import type { AnswerChangeState } from "./saved-answer-undo";

export function createSavedAnswerEdits(context: {
  store: JobStore;
  sql: JobStore["sql"];
  answerState: AnswerChangeState;
  ruleForAnswer: ReturnType<typeof createAnswerRecords>["ruleForAnswer"];
  savedAnswersChanged: () => void;
  resolveMatching: ReturnType<
    typeof createExactQuestionReuse
  >["resolveMatching"];
  bulk: ReturnType<typeof createNeedsYouBulk>;
  changed: () => void;
}) {
  const {
    store,
    sql,
    answerState,
    ruleForAnswer,
    savedAnswersChanged,
    resolveMatching,
    bulk,
    changed,
  } = context;

  return {
    saveAnswer(input: SaveFormAnswerInput): boolean {
      const value = SaveFormAnswerInputSchema.parse(input);
      return store.transaction(() => {
        ensureFactsSnapshot(store);
        const previous = sql(
          "SELECT input,options_json,answer_key,prompt,prompt_key,country,site_origin,option_fallback_json FROM form_answers WHERE id = ?",
        ).get(value.id) as
          | (Pick<
              Task,
              | "input"
              | "options_json"
              | "answer_key"
              | "prompt"
              | "prompt_key"
              | "country"
              | "site_origin"
            > & { option_fallback_json: string | null })
          | undefined;
        if (!previous) return false;
        answerState.current?.capture({ table: "form_answers", id: value.id });
        const answer = validateAnswer(previous, value.answer);
        const rule = ruleForAnswer(
          previous.option_fallback_json,
          value.optionFallback,
          answer,
        );
        sql(
          "UPDATE form_answers SET answer = ?, needs_confirmation = 0, updated_at = ? WHERE id = ?",
        ).run(answer, Date.now(), value.id);
        sql("UPDATE form_answers SET option_fallback_json=? WHERE id=?").run(
          rule,
          value.id,
        );
        savedAnswersChanged();
        resolveMatching({
          key: previous.answer_key,
          prompt: previous.prompt,
          country: previous.country,
          siteOrigin: previous.site_origin,
          answer,
          answerId: value.id,
        });
        bulk.recheckLinked(null, {
          keys: [previous],
          siteOrigin: previous.site_origin,
        });
        changed();
        return true;
      });
    },
    forgetAnswers(input: ForgetFormAnswersInput): number {
      const selection = ForgetFormAnswersInputSchema.parse(input);
      return store.transaction(() => {
        ensureFactsSnapshot(store);
        const match =
          "filter" in selection ? matchText(selection.filter.text) : "";
        const where =
          "ids" in selection
            ? "id IN (SELECT value FROM json_each(?))"
            : `${selection.filter.text && !match ? "0" : "1"} AND id NOT IN (SELECT value FROM json_each(?))${match ? " AND id IN (SELECT rowid FROM form_answers_text WHERE form_answers_text MATCH ?)" : ""}`;
        const params = [
          JSON.stringify("ids" in selection ? selection.ids : selection.except),
          ...(match ? [match] : []),
        ];
        const selected = sql(`SELECT id FROM form_answers WHERE ${where}`).all(
          ...params,
        ) as { id: number }[];
        if (!selected.length) return 0;
        for (const row of selected)
          answerState.current?.capture({ table: "form_answers", id: row.id });
        const ids = JSON.stringify(selected.map((row) => row.id));
        const now = Date.now();
        sql(`INSERT OR IGNORE INTO forgotten_form_answer_sources(task_id, answer_id, withdrawn_at)
          SELECT task_id, json_extract(question_context_json, '$.resolvedByAnswerId'), ?
          FROM application_needs_you
          WHERE json_extract(question_context_json, '$.resolvedByAnswerId')
            IN (SELECT value FROM json_each(?))`).run(now, ids);
        // Older bulk saves copied one reply under several keys. Preserve
        // the withdrawal on the original local copy as well, even if a job
        // is waiting for a different answer. Never follow same_as links,
        // change answers kept to one role/employer, or infer from wording.
        sql(`INSERT OR IGNORE INTO forgotten_form_answer_sources(task_id, answer_id, withdrawn_at)
          SELECT t.id, f.id, ? FROM form_answers f JOIN needs_you t
            ON t.answer_key=f.answer_key AND t.country=f.country AND t.answer=f.answer
           AND (f.site_origin=t.site_origin OR f.site_origin='')
          WHERE f.id IN (SELECT value FROM json_each(?)) AND f.needs_confirmation=0
            AND t.kind='question' AND t.resolved_at IS NOT NULL AND t.input<>'file'
            AND (t.answer_scope='global' OR (COALESCE(t.answer_scope,'')=''
              AND f.site_origin=t.site_origin AND f.prompt=t.prompt))
            AND NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.task_id=t.id
              AND json_extract(n.question_context_json, '$.resolvedByAnswerId') IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM form_answers other WHERE other.answer_key=t.answer_key
              AND other.country=t.country AND other.site_origin=t.site_origin
              AND other.id NOT IN (SELECT value FROM json_each(?)))`).run(
          now,
          ids,
          ids,
        );
        const result = sql(
          "DELETE FROM form_answers WHERE id IN (SELECT value FROM json_each(?))",
        ).run(ids);
        if (result.changes) {
          savedAnswersChanged();
          changed();
        }
        return Number(result.changes);
      });
    },

    forgetAnswer(
      key: string,
      inputScope: Partial<FormAnswerScope> = {},
    ): boolean {
      const scope = FormAnswerScopeSchema.parse(inputScope);
      return store.transaction(() => {
        const result = sql(
          "DELETE FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ?",
        ).run(key, scope.country, scope.siteOrigin);
        if (result.changes) {
          savedAnswersChanged();
          changed();
        }
        return !!result.changes;
      });
    },
  };
}

export function createCorrectedAnswers(context: { sql: JobStore["sql"] }) {
  const { sql } = context;

  /** The application's own earlier answer as the person now wants it reused:
   * corrected, or none when withdrawn. The stored row is left as it was. */
  const asCorrected = (task: Task | undefined): Task | undefined => {
    if (!task || task.answer === null) return task;
    const edit = sql(
      `SELECT answer, scope FROM employer_answer_edits WHERE task_id = ?
       UNION ALL SELECT NULL, 'withdrawn' FROM forgotten_form_answer_sources WHERE task_id = ?`,
    ).get(task.id, task.id) as
      | { answer: string | null; scope: string | null }
      | undefined;
    if (!edit) return task;
    if (edit.scope === "withdrawn") return undefined;
    return edit.answer === null ? task : { ...task, answer: edit.answer };
  };
  return { asCorrected };
}
