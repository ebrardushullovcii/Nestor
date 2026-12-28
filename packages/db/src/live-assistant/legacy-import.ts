import type { LiveSession, LiveTranscriptLine } from "@nestor/contracts";
import { legacySessions, type LegacySession } from "./legacy-sessions";
import type { DatabaseSync } from "node:sqlite";

import { toTurns } from "./legacy-turns";
import { repairTyped } from "./legacy-repair";
import { lineValues, turnValues } from "./rows";
import { inTransaction } from "./schema";

/**
 * One-time copy of sessions kept by the retired workspace store
 * (`live-assistant-workspace.json` and its `.sqlite` sidecar). The old
 * files are only read; a receipt in `meta` stops a second import.
 */

const RECEIPT_KEY = "legacy_import";
function toSession(old: LegacySession): LiveSession {
  const ended = old.status === "ended" || old.status === "review_ready";
  return {
    id: old.id,
    status: ended ? "ended" : "interrupted",
    title: old.targetContext.label,
    context: "",
    startedAt: old.startedAt,
    endedAt: old.endedAt ?? old.startedAt,
    lineCount: 0,
    turnCount: 0,
  };
}

function toLines(old: LegacySession): LiveTranscriptLine[] {
  return old.transcriptSegments
    .filter((segment) => segment.source !== "typed_question")
    .map((segment, seq) => ({
      id: `${old.id}-l${seq}`,
      sessionId: old.id,
      seq,
      speaker: segment.source === "microphone" ? "me" : "them",
      text: segment.text,
      startedAt: segment.startedAt,
      endedAt: segment.endedAt ?? segment.startedAt,
      engine: segment.engineKind,
      engineMs: 0,
    }));
}

function insertSession(database: DatabaseSync, old: LegacySession): void {
  const session = toSession(old);
  database
    .prepare(
      "INSERT INTO sessions (id,status,title,context,started_at,ended_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      session.id,
      session.status,
      session.title,
      session.context,
      session.startedAt,
      session.endedAt,
    );
  const line = database.prepare(
    "INSERT INTO transcript_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const lines = toLines(old);
  for (const entry of lines) line.run(...lineValues(entry));
  const turnRow = database.prepare(
    "INSERT INTO turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const entry of toTurns(old)) turnRow.run(...turnValues(entry));
  const note = database.prepare("INSERT INTO notes VALUES (?, ?, ?, ?, ?)");
  old.transcriptAnnotations.forEach((annotation, index) => {
    const lineIndex = old.transcriptSegments
      .filter((s) => s.source !== "typed_question")
      .findIndex((s) => s.id === annotation.transcriptSegmentId);
    const lineId = lineIndex < 0 ? null : `${old.id}-l${lineIndex}`;
    note.run(
      `${old.id}-n${index}`,
      old.id,
      lineId,
      annotation.body,
      annotation.createdAt,
    );
  });
}

export function importLegacyLiveAssistant(
  database: DatabaseSync,
  legacyFilePath: string,
): number {
  const receipt = database
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get(RECEIPT_KEY);
  const prior = receipt
    ? (JSON.parse(String(receipt.value)) as {
        version?: number;
        sessions: number;
      })
    : undefined;
  if (prior?.version === 2) return 0;
  const sessions = legacySessions(legacyFilePath);
  if (!sessions || (!sessions.length && prior?.sessions)) return 0;
  const collision = database.prepare(
    "SELECT 1 FROM sessions WHERE id=? AND started_at<>?",
  );
  if (sessions.some((s) => collision.get(s.id, s.startedAt))) {
    console.warn(
      "An old call ID is already in use. Call history import will retry on the next launch.",
    );
    return 0;
  }
  const exists = database.prepare(
    "SELECT 1 FROM sessions WHERE id=? AND started_at=?",
  );
  const retained = sessions.filter((s) => exists.get(s.id, s.startedAt));
  // v1 recorded a count, not IDs. Missing calls are safe to recover only
  // when we can account for every previously imported session.
  const canRecover = !prior || retained.length === prior.sessions;
  let copied = 0;
  inTransaction(database, () => {
    for (const session of sessions) {
      if (exists.get(session.id, session.startedAt)) {
        if (prior) repairTyped(database, session);
      } else if (canRecover) {
        insertSession(database, session);
        copied++;
      }
    }
    const value = JSON.stringify({
      version: 2,
      at: new Date().toISOString(),
      sessions: retained.length + copied,
    });
    database
      .prepare("INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)")
      .run(RECEIPT_KEY, value);
  });
  return copied;
}
