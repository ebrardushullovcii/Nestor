import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  type EmployerAnswerUse,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { advanceApplicationFacts } from "../answers/reuse/answer-recheck";
import { KEPT_EMPLOYER_ANSWER } from "./employer-answer-edits";
import { strictEmployerKey } from "./employer-needs-you";
import type { JobStore } from "../../shared/store";
import type { Task } from "../cards/task";
import type { createJournal } from "../workbench/journal";
import { type NeedsYouBulkDeps } from "../workbench/workbench-context";
import type { createEmployerAnswerHistory } from "./employer-answer-history";
import { ensureFactsSnapshot } from "../answers/saved/answer-facts-snapshot";
export function createEmployerAnswerChanges(context: {
  store: JobStore;
  sql: JobStore["sql"];
  deps: NeedsYouBulkDeps;
  employerAnswerRoles: ReturnType<
    typeof createEmployerAnswerHistory
  >["employerAnswerRoles"];
  journal: ReturnType<typeof createJournal>;
}) {
  const { store, sql, deps, employerAnswerRoles, journal } = context;

  /**
   * The person's correction for later forms. The question keeps the answer
   * that was used, so every sent application keeps its record.
   */
  function changeEmployerAnswer(
    input: NeedsYouTriageCommandInput<"change_employer_answer">,
  ): NeedsYouTriageCommandOutput<"change_employer_answer"> {
    const value =
      NEEDS_YOU_TRIAGE_COMMANDS.change_employer_answer.input.parse(input);
    return store.transaction(() => {
      const task = sql(
        `SELECT t.* FROM needs_you t WHERE t.id = ? AND ${KEPT_EMPLOYER_ANSWER}`,
      ).get(value.taskId) as (Task & { answer: string }) | undefined;
      if (!task)
        throw new Error("This answer is no longer kept for an employer.");
      const current = sql(
        "SELECT answer, scope FROM employer_answer_edits WHERE task_id = ?",
      ).get(task.id) as
        | { answer: string | null; scope: EmployerAnswerUse | null }
        | undefined;
      let answer = current?.answer ?? null;
      let scope = current?.scope ?? null;
      if (value.answer !== undefined) {
        const fitted = deps.validateAnswer(task, value.answer);
        answer = fitted === task.answer ? null : fitted;
      }
      const original = task.question_employer_key ? "employer" : "role";
      if (value.use !== undefined) {
        if (value.use === "employer" && original === "role") {
          // Reuse at an employer needs that employer's name on its roles.
          const companies = new Set(
            employerAnswerRoles([task.id]).map((role) =>
              strictEmployerKey(role.company),
            ),
          );
          if (companies.size !== 1 || companies.has(null))
            throw new Error(
              "This answer's roles don't name one employer, so it stays with them.",
            );
        }
        scope = value.use === original ? null : value.use;
      }
      if (
        answer === (current?.answer ?? null) &&
        scope === (current?.scope ?? null)
      )
        return { changed: false, undoId: null };
      const beforeUse = current?.scope ?? original;
      const afterUse = scope ?? original;
      const affectsEmployerFacts =
        beforeUse === "employer" || afterUse === "employer";
      if (affectsEmployerFacts) ensureFactsSnapshot(store);
      const entry = journal.begin();
      entry.capture("employer_answer_edits", { task_id: task.id }, !current);
      const at = Date.now();
      if (answer === null && scope === null)
        sql("DELETE FROM employer_answer_edits WHERE task_id = ?").run(task.id);
      else
        sql(`INSERT INTO employer_answer_edits (task_id, answer, scope, updated_at)
          VALUES (?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET
          answer = excluded.answer, scope = excluded.scope, updated_at = excluded.updated_at`).run(
          task.id,
          answer,
          scope,
          at,
        );
      // The change in order, so the list can show what later forms had
      // when. Undo takes it back with the edit.
      const logged = Number(
        sql(`INSERT INTO employer_answer_history (task_id, at, answer, use)
          VALUES (?, ?, ?, ?)`).run(
          task.id,
          at,
          answer ?? task.answer,
          afterUse,
        ).lastInsertRowid,
      );
      entry.capture("employer_answer_history", { id: logged }, true);
      if (affectsEmployerFacts) {
        // What later forms at this employer are told changed: the waiting
        // ones read it once the edit settles, if their model says it helps.
        entry.capture("application_facts_revision", { id: 1 });
        advanceApplicationFacts(store);
      }
      deps.changed();
      return { changed: true, undoId: entry.finish("employer_answer") };
    });
  }
  return { changeEmployerAnswer };
}
