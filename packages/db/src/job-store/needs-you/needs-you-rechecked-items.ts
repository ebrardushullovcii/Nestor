import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  reusableAnswerCountry,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { applicationsDueForRecheck } from "./answer-recheck";
import type { JobStore } from "../shared/store";
import type { Task } from "./needs-you-task";
import type { createJournal } from "./needs-you-journal";
import {
  DRAFTED_QUESTION_IDS,
  waitsOnItem,
  perApplicationTask,
} from "./needs-you-card-queries";
import { type NeedsYouBulkDeps } from "./needs-you-bulk-context";
import type { createAnswerJournal } from "./needs-you-answer-journal";
import type { createWorkbenchLinks } from "./needs-you-workbench-links";
import type { createAnswerRechecks } from "./needs-you-answer-rechecks";
export function createRecheckedItems(context: {
  store: JobStore;
  sql: JobStore["sql"];
  deps: NeedsYouBulkDeps;
  journal: ReturnType<typeof createJournal>;
  captureTasks: ReturnType<typeof createAnswerJournal>["captureTasks"];
  openLinks: ReturnType<typeof createWorkbenchLinks>["openLinks"];
  recheck: ReturnType<typeof createAnswerRechecks>["recheck"];
}) {
  const { store, sql, deps, journal, captureTasks, openLinks, recheck } =
    context;

  /**
   * Checks waiting items again with what the person has saved since they
   * opened: a saved answer for the same question settles it now, and every
   * other waiting form reads its facts again, so its model decides whether
   * Profile and saved answers already cover what it asked.
   */
  function recheckItems(
    input: NeedsYouTriageCommandInput<"recheck_needs_you">,
  ): NeedsYouTriageCommandOutput<"recheck_needs_you"> {
    const { taskIds } =
      NEEDS_YOU_TRIAGE_COMMANDS.recheck_needs_you.input.parse(input);
    return store.transaction(() => {
      const drafted = new Set(
        sql(DRAFTED_QUESTION_IDS)
          .all()
          .map((row) => Number(row.id)),
      );
      const questions = [...new Set(taskIds)]
        .map((id) => deps.get(id))
        .filter(
          (task): task is Task =>
            !!task &&
            task.kind === "question" &&
            task.resolved_at === null &&
            !task.parked_at &&
            !drafted.has(task.id) &&
            task.input !== "file" &&
            !perApplicationTask(task),
        );
      const entry = journal.begin();
      let resolved = 0;
      let queued = 0;
      for (const task of questions) {
        if (task.answer_scope === "employer") continue;
        // Application-model handoffs carry an ask reason and opt out of legacy
        // key-only reuse; their next recheck run reads saved answers with full
        // prompt/terms context instead of auto-resolving by key alone.
        if (task.reuse_prompt !== 1 && task.ask_reason_json !== null) continue;
        const country = reusableAnswerCountry(deps.toTask(task));
        if (country === null) continue;
        const saved = sql(`SELECT id, answer, input FROM form_answers
            WHERE answer_key = ? AND country = ? AND site_origin IN ('', ?)
              AND needs_confirmation = 0
            ORDER BY (site_origin = ?) DESC, updated_at DESC, id DESC LIMIT 1`).get(
          task.answer_key,
          country,
          task.site_origin,
          task.site_origin,
        ) as { id: number; answer: string; input: string } | undefined;
        if (!saved || saved.input !== deps.inputOf(task)) continue;
        let fitted: string;
        try {
          fitted = deps.validateAnswer(task, saved.answer);
        } catch {
          // Another form's choices: its model reads the answer below.
          continue;
        }
        captureTasks(entry, [task.id]);
        queued += deps.resolve(task, fitted, "reuse", saved.id);
        resolved++;
      }
      const waiting = new Set(
        openLinks(questions.map((task) => task.id))
          .filter((link) => link.kind === "question" && waitsOnItem(link))
          .map((link) => link.application_id),
      );
      const requested = recheck(entry, waiting);
      // The timestamp records intent. Only the same queue that Apply can
      // claim counts as ready (another step or a draft can keep a form open).
      const due = requested
        ? applicationsDueForRecheck(store)
        : new Set<number>();
      const rechecking = [...waiting].filter((id) => due.has(id)).length;
      if (resolved || requested) deps.changed();
      return {
        resolved,
        queued,
        rechecking,
        waiting: requested - rechecking,
        undoId: entry.finish("recheck"),
      };
    });
  }
  return { recheckItems };
}
