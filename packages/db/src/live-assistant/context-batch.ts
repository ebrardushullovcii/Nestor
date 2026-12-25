import { toLine, toTurn } from "./rows";
import type { LiveFile } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

/** Keyset reads keep the cost independent of call length. No pictures,
 * profile data, pending turns or failed answers enter the summary request; an
 * attached file does, whatever became of its answer. `pictures` says that the
 * answer is about some. */
export function contextBatch(database: DatabaseSync) {
  const batch = (remote: boolean) =>
    database.prepare(
      `SELECT seq, speaker, speaker_name, text FROM transcript_lines WHERE session_id = ? AND seq >= ? ${remote ? "AND speaker = 'them'" : ""} ORDER BY seq LIMIT ?`,
    );
  const lines = batch(false),
    remoteLines = batch(true);
  const turns = database.prepare(
    "SELECT seq, question, answer, files, json_array_length(attachments) AS pictures FROM turns WHERE session_id = ? AND seq >= ? AND (status = 'done' OR files IS NOT NULL) ORDER BY seq LIMIT ?",
  );
  return (
    id: string,
    next: { line: number; turn: number },
    limit: { lines: number; turns: number; remoteOnly?: boolean },
  ) => ({
    lines: (limit.remoteOnly ? remoteLines : lines)
      .all(id, next.line, limit.lines)
      .map((row) => ({
        seq: Number(row.seq),
        speaker: String(row.speaker),
        ...(row.speaker_name ? { speakerName: String(row.speaker_name) } : {}),
        text: String(row.text),
      })),
    turns: turns.all(id, next.turn, limit.turns).map((row) => ({
      seq: Number(row.seq),
      question: String(row.question),
      draft: String(row.answer),
      ...(row.pictures ? { pictures: Number(row.pictures) } : {}),
      ...(row.files
        ? { files: JSON.parse(String(row.files)) as readonly LiveFile[] }
        : {}),
    })),
  });
}

interface TailLimits {
  lines: number;
  turns: number;
  /** Those with an answer, also one still being written or stopped halfway, and those with a file or a picture. */
  answered?: boolean;
  remoteOnly?: boolean;
  fromTurn?: number;
}
export function tailQuery(database: DatabaseSync) {
  const tail = (remote: boolean) =>
    database.prepare(
      `SELECT * FROM (SELECT * FROM transcript_lines WHERE session_id = ? ${remote ? "AND speaker = 'them'" : ""} ORDER BY seq DESC LIMIT ?) ORDER BY seq`,
    );
  const lines = tail(false),
    remoteLines = tail(true);
  const answered = database.prepare(
    "SELECT * FROM (SELECT * FROM turns WHERE session_id = ? AND seq >= ? AND (status IN ('done', 'cancelled', 'streaming') OR files IS NOT NULL OR (status = 'failed' AND attachments <> '[]')) ORDER BY seq DESC LIMIT ?) ORDER BY seq",
  );
  const turns = database.prepare(
    "SELECT * FROM (SELECT * FROM turns WHERE session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq",
  );
  return (id: string, limits: TailLimits) => ({
    lines: (limits.remoteOnly ? remoteLines : lines)
      .all(id, limits.lines)
      .map(toLine),
    turns: (limits.answered
      ? answered.all(id, limits.fromTurn ?? 0, limits.turns)
      : turns.all(id, limits.turns)
    ).map(toTurn),
  });
}
