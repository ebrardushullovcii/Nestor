import {
  LIVE_NO_JOB,
  type LiveJobLink,
  type LivePrepTurn,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

// Job Finder can reuse a row id after a deletion. Match the saved job label too.
const key = (job: LiveJobLink) =>
  JSON.stringify([job.id, job.company, job.title]);

/** Prep without a job belongs to the call it was for, or to the next one. */
export const callPrep = (sessionId = ""): LiveJobLink => ({
  id: LIVE_NO_JOB,
  company: "",
  title: sessionId,
});

export function prepChat(database: DatabaseSync) {
  const list = database.prepare(
    "SELECT question, answer, stopped FROM prep_turns WHERE job_key = ? ORDER BY id",
  );
  const recent = database.prepare(
    "SELECT question, answer FROM prep_turns WHERE job_key = ? AND stopped IS NULL ORDER BY id DESC LIMIT 6",
  );
  const append = database.prepare(
    "INSERT INTO prep_turns (job_key, question, answer, stopped) VALUES (?, ?, ?, ?)",
  );
  const clear = database.prepare("DELETE FROM prep_turns WHERE job_key = ?");
  const move = database.prepare(
    "UPDATE prep_turns SET job_key = ? WHERE job_key = ?",
  );
  return {
    ofCall: callPrep,
    /** The next call has started, so its prep is now that call's. */
    keep: (sessionId: string) =>
      void move.run(key(callPrep(sessionId)), key(callPrep())),
    /** What was answered. One that was stopped is no answer. */
    recent: (job: LiveJobLink) =>
      recent.all(key(job)).reverse().map(toExchange),
    list: (job: LiveJobLink) => list.all(key(job)).map(toExchange),
    append: (job: LiveJobLink, turn: LivePrepTurn) =>
      void append.run(
        key(job),
        turn.question,
        turn.answer,
        turn.stopped ? 1 : null,
      ),
    clear: (job: LiveJobLink) => void clear.run(key(job)),
  };
}

function toExchange(row: Record<string, unknown>): LivePrepTurn {
  return {
    question: String(row.question),
    answer: String(row.answer),
    ...(row.stopped ? { stopped: true } : {}),
  };
}
