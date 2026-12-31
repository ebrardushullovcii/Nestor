import type { JobFit, JobFitHistoryEntry } from "@nestor/contracts";
import { isDeepStrictEqual } from "node:util";
import type { Statements } from "../shared/statements";

export const FIT_HISTORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS job_fit_history (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  scored_at TEXT NOT NULL,
  before_score INTEGER NOT NULL,
  after_score INTEGER NOT NULL,
  changed INTEGER NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS job_fit_history_by_job
  ON job_fit_history(job_id, scored_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS job_fit_changes_by_job
  ON job_fit_history(job_id, scored_at DESC, id DESC) WHERE changed=1;
`;

function judgment(fit: JobFit) {
  return {
    ...fit,
    scoredAt: undefined,
    inputFingerprint: undefined,
    contextFingerprint: undefined,
    // Naming the rubric that made a saved judgment does not change it.
    scorerVersion: undefined,
  };
}

/** Record completed re-scores, including unchanged judgments. Replaying the
 * same pair (e.g. importing an interrupted refresh) is idempotent. */
export function recordFitChange(
  sql: Statements,
  { jobId, before, after }: JobFitHistoryEntry,
): number {
  if (isDeepStrictEqual(before, after)) return 0;
  const changed = !isDeepStrictEqual(judgment(before), judgment(after));
  const at = after.scoredAt;
  // Import validation can reorder object keys relative to the original write.
  const candidates = sql(`SELECT before_json, after_json FROM job_fit_history
    WHERE job_id=? AND scored_at=?`).all(jobId, at);
  if (
    candidates.some(
      (row) =>
        isDeepStrictEqual(JSON.parse(String(row.before_json)), before) &&
        isDeepStrictEqual(JSON.parse(String(row.after_json)), after),
    )
  )
    return 0;
  return Number(
    sql(`INSERT INTO job_fit_history
      (job_id, scored_at, before_score, after_score, changed, before_json, after_json)
    VALUES(?,?,?,?,?,?,?)`).run(
      jobId,
      at,
      before.score,
      after.score,
      Number(changed),
      JSON.stringify(before),
      JSON.stringify(after),
    ).changes,
  );
}

export function readFitHistory(
  sql: Statements,
  jobId: number,
): JobFitHistoryEntry[] {
  const rows = sql(`SELECT before_json, after_json FROM job_fit_history
    WHERE job_id=? ORDER BY scored_at DESC, id DESC`).all(jobId) as {
    before_json: string;
    after_json: string;
  }[];
  return rows.map((row) => ({
    jobId,
    before: JSON.parse(row.before_json) as JobFit,
    after: JSON.parse(row.after_json) as JobFit,
  }));
}

// A wording-only refresh must not erase a score transition. An imported
// historical pair can predate the score on screen, so don't invent a delta
// between that pair's baseline and an unrelated current judgment.
export const PREVIOUS_FIT_SCORE = `(SELECT CASE WHEN h.after_score=j.fit_score THEN h.before_score END
  FROM job_fit_history h WHERE h.job_id=j.id AND h.changed=1 AND h.before_score<>h.after_score
  ORDER BY h.scored_at DESC, h.id DESC LIMIT 1)`;
