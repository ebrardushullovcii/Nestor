import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import type { Task } from "../../cards/task";
import type { createJournal } from "../../workbench/journal";
import { SHARED_ANSWER_TARGET } from "../../cards/card-queries";
import { type NeedsYouBulkDeps } from "../../workbench/workbench-context";
import type { createAnswerJournal } from "../saved/answer-journal";
import type { createReusableAnswerWrites } from "./reusable-answer-writes";
import type { createAnswerRechecks } from "./answer-rechecks";
export function createPromotedAnswers(context: {
  store: JobStore;
  sql: JobStore["sql"];
  journal: ReturnType<typeof createJournal>;
  captureAnswers: ReturnType<typeof createAnswerJournal>["captureAnswers"];
  captureTasks: ReturnType<typeof createAnswerJournal>["captureTasks"];
  remapAnswerSources: ReturnType<
    typeof createReusableAnswerWrites
  >["remapAnswerSources"];
  deps: NeedsYouBulkDeps;
  recheckLinked: ReturnType<typeof createAnswerRechecks>["recheckLinked"];
}) {
  const {
    store,
    sql,
    journal,
    captureAnswers,
    captureTasks,
    remapAnswerSources,
    deps,
    recheckLinked,
  } = context;

  function promoteAnswers(
    input: NeedsYouTriageCommandInput<"promote_form_answers">,
  ): NeedsYouTriageCommandOutput<"promote_form_answers"> {
    const { ids } =
      NEEDS_YOU_TRIAGE_COMMANDS.promote_form_answers.input.parse(input);
    return store.transaction(() => {
      const rows = sql(
        "SELECT id, answer_key, country, site_origin FROM form_answers WHERE id IN (SELECT value FROM json_each(?)) AND site_origin <> '' ORDER BY updated_at, id",
      ).all(JSON.stringify(ids)) as Array<{
        id: number;
        answer_key: string;
        country: string;
        site_origin: string;
      }>;
      if (!rows.length)
        return { promoted: 0, queued: 0, rechecking: 0, undoId: null };
      const entry = journal.begin();
      for (const row of rows)
        captureAnswers(entry, row.answer_key, row.country);
      const waiting = sql(`SELECT t.* FROM needs_you t JOIN json_each(?) k
          ON json_extract(k.value, '$[0]') = t.answer_key AND json_extract(k.value, '$[1]') = t.country
        WHERE t.kind = 'question' AND t.resolved_at IS NULL
          AND COALESCE(t.answer_scope, '') <> 'employer'
          AND (t.reuse_prompt = 1 OR t.ask_reason_json IS NULL)
          -- A hiring country's question waits for its form's own check.
          AND NOT (json_valid(t.ask_reason_json)
            AND json_extract(t.ask_reason_json, '$.eligibilityContext') IS NOT NULL)
          AND ${SHARED_ANSWER_TARGET}`).all(
        JSON.stringify(rows.map((row) => [row.answer_key, row.country])),
      ) as Task[];
      captureTasks(
        entry,
        waiting.map((task) => task.id),
      );
      const replacements = new Map<number, number>();
      const now = Date.now();
      for (const row of rows) {
        const global = sql(
          "SELECT id FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ''",
        ).get(row.answer_key, row.country) as { id: number } | undefined;
        if (global) {
          // The newest site answer becomes the one for every site.
          sql(`UPDATE form_answers SET (prompt, prompt_key, answer, input, options_json, kind, label,
              role_families_json, proof_entry_ids_json, needs_confirmation, option_fallback_json, fact_key, updated_at) =
            (SELECT prompt, prompt_key, answer, input, options_json, kind, label,
              role_families_json, proof_entry_ids_json, needs_confirmation, option_fallback_json, fact_key, ?
             FROM form_answers WHERE id = ?) WHERE id = ?`).run(
            now,
            row.id,
            global.id,
          );
          replacements.set(row.id, global.id);
          sql("DELETE FROM form_answers WHERE id = ?").run(row.id);
        } else
          sql(
            "UPDATE form_answers SET site_origin = '', updated_at = ? WHERE id = ?",
          ).run(now, row.id);
      }
      remapAnswerSources(entry, replacements);
      let queued = 0;
      for (const task of waiting) {
        const saved = sql(
          "SELECT id, answer, input FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = '' AND needs_confirmation = 0",
        ).get(task.answer_key, task.country) as
          | { id: number; answer: string; input: string }
          | undefined;
        if (!saved || saved.input !== deps.inputOf(task)) continue;
        try {
          queued += deps.resolve(
            task,
            deps.validateAnswer(task, saved.answer),
            "reuse",
            saved.id,
          );
        } catch {
          /* Another site's options: the form's next check decides. */
        }
      }
      const confirmed = rows.filter((row) =>
        sql(
          "SELECT 1 FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = '' AND needs_confirmation = 0",
        ).get(row.answer_key, row.country),
      );
      const rechecking = recheckLinked(entry, { keys: confirmed });
      deps.savedAnswersChanged();
      deps.changed();
      return {
        promoted: rows.length,
        queued,
        rechecking,
        undoId: entry.finish("promote"),
      };
    });
  }
  return { promoteAnswers };
}
