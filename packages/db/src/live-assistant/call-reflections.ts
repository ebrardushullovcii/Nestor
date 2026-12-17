import type {
  LiveSpeakerEdit,
  LiveReflection,
  LiveProgress,
} from "@nestor/contracts";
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
  const reflect = db.prepare(`INSERT INTO interview_reflections
    SELECT id,?,? FROM sessions WHERE id=? AND ended_at IS NOT NULL
    ON CONFLICT(session_id) DO UPDATE SET goal=excluded.goal, result=excluded.result`);
  const recent = db.prepare(`WITH calls AS (
    SELECT id,title,started_at,interview FROM sessions
    WHERE ended_at IS NOT NULL AND (job IS NOT NULL OR interview <> 'general')
    ORDER BY started_at DESC,id DESC LIMIT 12
  ) SELECT c.*, r.goal, r.result,
    (SELECT count(*) FROM transcript_lines WHERE session_id=c.id AND speaker='me') replies,
    (SELECT count(*) FROM turns WHERE session_id=c.id AND status='done') questions
    FROM calls c LEFT JOIN interview_reflections r ON r.session_id=c.id
    ORDER BY started_at DESC,id DESC`);
  return {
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
    reflect({ sessionId, goal, result }: LiveReflection) {
      if (!reflect.run(goal, result, sessionId).changes)
        throw new Error("Select a finished interview.");
    },
    reflection(sessionId: string) {
      const row = db
        .prepare(
          "SELECT goal,result FROM interview_reflections WHERE session_id=?",
        )
        .get(sessionId);
      return {
        goal: String(row?.goal ?? ""),
        result: String(row?.result ?? ""),
      };
    },
    progress(): LiveProgress[] {
      return recent.all().map((row) => ({
        sessionId: String(row.id),
        title: String(row.title),
        round: String(row.interview ?? "general"),
        startedAt: String(row.started_at),
        goal: String(row.goal ?? ""),
        result: String(row.result ?? ""),
        replies: Number(row.replies),
        questions: Number(row.questions),
      }));
    },
  };
}

export function lookupSession(query: StatementSync) {
  return (id: string) => {
    const row = query.get(id);
    return row ? toSession(row) : null;
  };
}
