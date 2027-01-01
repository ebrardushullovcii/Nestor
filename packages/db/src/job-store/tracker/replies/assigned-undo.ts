import type {
  ReplyCheckOutcome,
  TrackerEventAtPrecision,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";

type StoredAssignedPossibleMatchUndo = {
  undo_id: number;
  ambiguous_id: number;
  recorded_at: number;
  outcome: ReplyCheckOutcome;
  title: string | null;
  summary: string | null;
  at: number | null;
  at_precision: TrackerEventAtPrecision | null;
  at_day: string | null;
  due_at: number | null;
  place: string | null;
  keep_current_status: number;
  candidates_json: string;
};

export function readAssignedPossibleMatchUndo(
  store: JobStore,
  undoId: number,
): StoredAssignedPossibleMatchUndo | null {
  return (
    (store
      .sql("SELECT * FROM tracker_reply_assigned_undo WHERE undo_id = ?")
      .get(undoId) as StoredAssignedPossibleMatchUndo | undefined) ?? null
  );
}

/**
 * Restores an ambiguous reply when the person undoes assigning it to a role,
 * clearing its candidate dedupe fingerprints so they can assign it to another
 * candidate role or dismiss it.
 */
export function restoreAssignedPossibleMatch(
  store: JobStore,
  snapshot: StoredAssignedPossibleMatchUndo,
): boolean {
  const { sql } = store;
  const candidates = JSON.parse(snapshot.candidates_json) as Array<{
    jobId: number;
    fingerprint: string | null;
  }>;
  const fingerprints = [
    ...new Set(
      candidates
        .map((candidate) => candidate.fingerprint)
        .filter((fp): fp is string => typeof fp === "string" && fp.length > 0),
    ),
  ];
  if (fingerprints.length > 0) {
    sql(
      "DELETE FROM tracker_reply_dedupe WHERE fingerprint IN (SELECT value FROM json_each(?))",
    ).run(JSON.stringify(fingerprints));
  }
  sql("DELETE FROM tracker_reply_assigned_undo WHERE undo_id = ?").run(
    snapshot.undo_id,
  );
  const liveCandidates = candidates.filter((candidate) =>
    Boolean(sql("SELECT 1 FROM tracker WHERE job_id = ?").get(candidate.jobId)),
  );
  if (liveCandidates.length === 0) return false;
  if (
    fingerprints.length > 0 &&
    sql(
      `SELECT 1 FROM tracker_reply_candidates
       WHERE fingerprint IN (SELECT value FROM json_each(?)) LIMIT 1`,
    ).get(JSON.stringify(fingerprints))
  ) {
    return false;
  }
  const idInUse = Boolean(
    sql("SELECT 1 FROM tracker_reply_ambiguous WHERE id = ?").get(
      snapshot.ambiguous_id,
    ),
  );
  const restoredId = idInUse
    ? Number(
        sql(
          `INSERT INTO tracker_reply_ambiguous
             (recorded_at, outcome, title, summary, at, at_precision, at_day, due_at, place, keep_current_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          snapshot.recorded_at,
          snapshot.outcome,
          snapshot.title,
          snapshot.summary,
          snapshot.at,
          snapshot.at_precision,
          snapshot.at_day,
          snapshot.due_at,
          snapshot.place,
          snapshot.keep_current_status ?? 0,
        ).lastInsertRowid,
      )
    : (sql(
        `INSERT INTO tracker_reply_ambiguous
           (id, recorded_at, outcome, title, summary, at, at_precision, at_day, due_at, place, keep_current_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        snapshot.ambiguous_id,
        snapshot.recorded_at,
        snapshot.outcome,
        snapshot.title,
        snapshot.summary,
        snapshot.at,
        snapshot.at_precision,
        snapshot.at_day,
        snapshot.due_at,
        snapshot.place,
        snapshot.keep_current_status ?? 0,
      ),
      snapshot.ambiguous_id);
  const insertCandidate = sql(
    "INSERT OR IGNORE INTO tracker_reply_candidates (message_index, job_id, fingerprint) VALUES (?, ?, ?)",
  );
  for (const candidate of liveCandidates) {
    insertCandidate.run(restoredId, candidate.jobId, candidate.fingerprint);
  }
  return true;
}
