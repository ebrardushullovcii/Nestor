import type { LiveJobLink, LivePrepTurn } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

// Job Finder can reuse a row id after a deletion. Match the saved job label too.
const key = (job: LiveJobLink) =>
  JSON.stringify([job.id, job.company, job.title]);

export function prepChat(database: DatabaseSync) {
  const list = database.prepare(
    "SELECT question, answer FROM prep_turns WHERE job_key = ? ORDER BY id",
  );
  const recent = database.prepare(
    "SELECT question, answer FROM prep_turns WHERE job_key = ? ORDER BY id DESC LIMIT 6",
  );
  const append = database.prepare(
    "INSERT INTO prep_turns (job_key, question, answer) VALUES (?, ?, ?)",
  );
  const clear = database.prepare("DELETE FROM prep_turns WHERE job_key = ?");
  return {
    recent: (job: LiveJobLink) =>
      recent.all(key(job)).reverse().map(toExchange),
    list: (job: LiveJobLink) => list.all(key(job)).map(toExchange),
    append: (job: LiveJobLink, turn: LivePrepTurn) =>
      void append.run(key(job), turn.question, turn.answer),
    clear: (job: LiveJobLink) => void clear.run(key(job)),
  };
}

function toExchange(row: Record<string, unknown>): LivePrepTurn {
  return { question: String(row.question), answer: String(row.answer) };
}
