import type { JobStore } from "../../../shared/store";
import { type Task } from "../../cards/task";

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
