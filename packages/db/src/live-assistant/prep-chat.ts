import type { LiveJobLink, LivePrepTurn } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

// Job Finder can reuse a row id after a deletion. Match the saved job label too.
const key = (job: LiveJobLink) =>
  JSON.stringify([job.id, job.company, job.title]);

export function prepChat(database: DatabaseSync) {
  const list = database.prepare(
    "SELECT question, answer FROM prep_turns WHERE job_key = ? ORDER BY id",
  );
  const append = database.prepare(
    "INSERT INTO prep_turns (job_key, question, answer) VALUES (?, ?, ?)",
  );
  const clear = database.prepare("DELETE FROM prep_turns WHERE job_key = ?");
  return {
    list: (job: LiveJobLink) =>
      list.all(key(job)).map((row) => ({
        question: String(row.question),
        answer: String(row.answer),
      })),
    append: (job: LiveJobLink, turn: LivePrepTurn) =>
      void append.run(key(job), turn.question, turn.answer),
    clear: (job: LiveJobLink) => void clear.run(key(job)),
  };
}
