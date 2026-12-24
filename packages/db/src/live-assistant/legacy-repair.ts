import type { DatabaseSync } from "node:sqlite";
import type { LegacySession } from "./legacy-sessions";
import { legacyTurn } from "./legacy-turns";
import { turnValues } from "./rows";

// V1 also stored private prompts as remote speech. Only touch rows that
// still match the original archive. Preserve turn IDs, answers and notes.
export function repairTyped(db: DatabaseSync, old: LegacySession) {
  if (!old.transcriptSegments.some((s) => s.source === "typed_question"))
    return;
  const existing = db
    .prepare(
      "SELECT id, question, created_at FROM turns WHERE session_id=? AND model='legacy' ORDER BY seq",
    )
    .all(old.id);
  const pending = new Set(existing);
  let seq = Number(
    db
      .prepare("SELECT COALESCE(MAX(seq),-1)+1 n FROM turns WHERE session_id=?")
      .get(old.id)?.n,
  );
  const remove = db.prepare(
    "DELETE FROM transcript_lines WHERE id=? AND session_id=? AND speaker='them' AND text=? AND started_at=?",
  );
  const insert = db.prepare(
    "INSERT INTO turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  let changed = false;
  old.transcriptSegments.forEach((segment, index) => {
    if (segment.source !== "typed_question") return;
    const id = old.id + "-l" + index;
    if (!remove.run(id, old.id, segment.text, segment.startedAt).changes)
      return;
    changed = true;
    db.prepare(
      "UPDATE notes SET line_id=NULL WHERE session_id=? AND line_id=?",
    ).run(old.id, id);
    const match = existing.find(
      (t) =>
        pending.has(t) &&
        t.created_at === segment.startedAt &&
        (!String(t.question).trim() ||
          String(t.question).trim() === segment.text.trim()),
    );
    if (match) {
      pending.delete(match);
      if (!String(match.question).trim())
        db.prepare("UPDATE turns SET question=? WHERE id=?").run(
          segment.text,
          String(match.id),
        );
      return;
    }
    const entry = legacyTurn(
      old,
      { question: segment.text, createdAt: segment.startedAt, answer: "" },
      seq++,
    );
    insert.run(...turnValues(entry));
  });
  if (changed)
    db.prepare("UPDATE summaries SET error=? WHERE session_id=?").run(
      "Transcript corrected. Regenerate this summary.",
      old.id,
    );
}
