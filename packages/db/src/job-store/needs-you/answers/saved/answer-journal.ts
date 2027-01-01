import type { Journal } from "../../workbench/journal";
export function createAnswerJournal() {
  /** The items, their waiting applications, links and drafts, before a change. */
  function captureTasks(entry: Journal, ids: readonly number[]) {
    if (!ids.length) return;
    const list = JSON.stringify([...new Set(ids)]);
    entry.captureWhere("needs_you", "id IN (SELECT value FROM json_each(?))", [
      list,
    ]);
    entry.captureWhere(
      "needs_you_drafts",
      "task_id IN (SELECT value FROM json_each(?))",
      [list],
    );
    entry.captureWhere(
      "application_instructions",
      "application_id IN (SELECT application_id FROM application_needs_you WHERE task_id IN (SELECT value FROM json_each(?)))",
      [list],
    );
    entry.captureWhere(
      "applications",
      "id IN (SELECT application_id FROM application_needs_you WHERE task_id IN (SELECT value FROM json_each(?)))",
      [list],
    );
  }
  function captureAnswers(entry: Journal, key: string, country: string) {
    entry.captureWhere("form_answers", "answer_key = ? AND country = ?", [
      key,
      country,
    ]);
  }
  return { captureTasks, captureAnswers };
}
