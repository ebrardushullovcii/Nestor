import type { LiveFollowUp, LiveSpeakerEdit } from "@nestor/contracts";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { toTurn, toSession } from "./rows";
import { inTransaction } from "./schema";

export function interviewReview(db: DatabaseSync) {
  const turn = db.prepare("SELECT * FROM turns WHERE session_id=? AND id=?");
  const rename = db.prepare(
    "UPDATE transcript_lines SET speaker_name=? WHERE session_id=? AND id=? AND speaker='them'",
  );
  const invalidate = db.prepare(
    "UPDATE summaries SET error='Speaker attribution changed. Regenerate this summary.' WHERE session_id=?",
  );
  const reflection = db.prepare(
    "SELECT goal,result FROM interview_reflections WHERE session_id=?",
  );
  const followUp = db.prepare("SELECT body FROM follow_ups WHERE session_id=?");
  const saveFollowUp = db.prepare(`INSERT INTO follow_ups
    SELECT id,? FROM sessions WHERE id=? AND ended_at IS NOT NULL
    ON CONFLICT(session_id) DO UPDATE SET body=excluded.body`);
  return {
    saveFollowUp({ sessionId, text }: LiveFollowUp) {
      if (!saveFollowUp.run(text, sessionId).changes)
        throw new Error("Select a finished call.");
    },
    turn(sessionId: string, id: string) {
      const row = turn.get(sessionId, id);
      return row && toTurn(row);
    },
    editSpeaker({ sessionId, lineId, name }: LiveSpeakerEdit) {
      inTransaction(db, () => {
        if (!rename.run(name || null, sessionId, lineId).changes)
          throw new Error("Choose a line from the other side of the call.");
        invalidate.run(sessionId);
      });
    },
    /** What was written after the call, for its saved record. */
    afterwards(sessionId: string) {
      const row = reflection.get(sessionId);
      const goal = String(row?.goal ?? "");
      const result = String(row?.result ?? "");
      const text = String(followUp.get(sessionId)?.body ?? "");
      return {
        ...(goal || result ? { reflection: { goal, result } } : {}),
        ...(text ? { followUp: text } : {}),
      };
    },
  };
}

export function lookupSession(query: StatementSync) {
  return (id: string) => {
    const row = query.get(id);
    return row ? toSession(row) : null;
  };
}
