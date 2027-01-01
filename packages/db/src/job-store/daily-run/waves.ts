import {
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type ApplyJobSkip,
} from "@nestor/contracts";
import type { createDailyPreparation } from "./preparation";
import type { JobStore } from "../shared/store";
import { FIT_LOCKED_JOB, READY_FOR_FIT } from "../fit/fit-rules";
import { readResumePostingResult } from "../resumes/resume-row";
import { DAILY_INTAKE } from "./intake";

/** The batch of jobs a run takes through scores and resumes. */
export function createDailyRunWaves(
  store: JobStore,
  { preparation }: { preparation: ReturnType<typeof createDailyPreparation> },
) {
  const { sql } = store;

  return {
    ownsSearch(searchId: string): boolean {
      return !!sql(
        "SELECT 1 FROM daily_run_cycles WHERE search_id = ? LIMIT 1",
      ).get(searchId);
    },

    /** Pending fits can enter the ranking even when their previous score could not. */
    hasPendingFits(): boolean {
      return Boolean(
        sql(`SELECT 1 FROM jobs j
          JOIN job_details d ON d.job_id = j.id
          LEFT JOIN daily_run_shortlist own ON own.job_id = j.id
          WHERE j.stage = 'found' AND ${READY_FOR_FIT}
            AND j.hide_owner IS NOT 'closed_listing'
            AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%'
            AND ${DAILY_INTAKE}
          LIMIT 1`).get(),
      );
    },

    /** Move and record in one commit, before any resume worker gets notified. */
    shortlistWave(cycleId: string, ids: readonly number[]): number[] {
      return store.transaction(() => {
        const rows = sql(
          `SELECT j.id, j.stage FROM jobs j
           LEFT JOIN daily_run_shortlist own ON own.job_id = j.id
           WHERE j.id IN (SELECT value FROM json_each(?))
             AND ${DAILY_INTAKE}
             AND (j.stage = 'shortlisted' OR j.fit_stale = 0)`,
        ).all(JSON.stringify(ids)) as { id: number; stage: string }[];
        const fresh = rows.filter((r) => r.stage === "found").map((r) => r.id);
        if (fresh.length) {
          store.moveJobs({ selection: { ids: fresh }, to: "shortlisted" });
        }
        const owned = new Set(rows.map((r) => r.id));
        sql(
          `INSERT OR REPLACE INTO daily_run_shortlist(job_id, cycle_id)
           SELECT value, ? FROM json_each(?)`,
        ).run(cycleId, JSON.stringify([...owned]));
        sql(
          `INSERT OR IGNORE INTO daily_run_preparations(cycle_id, job_id)
           SELECT ?, value FROM json_each(?)`,
        ).run(cycleId, JSON.stringify([...owned]));
        sql(
          "UPDATE daily_run_cycles SET shortlisted_count = shortlisted_count + ? WHERE id = ?",
        ).run(owned.size, cycleId);
        return ids.filter((id) => owned.has(id));
      });
    },

    recordUnqueued(cycleId: string, skipped: readonly ApplyJobSkip[]) {
      if (skipped.length)
        store.transaction(() => preparation.record(cycleId, skipped));
    },

    deferWave(cycleId: string, ids: readonly number[]): void {
      store.transaction(() => {
        const deferred = sql(
          `DELETE FROM daily_run_shortlist WHERE cycle_id = ?
           AND job_id IN (SELECT value FROM json_each(?)) RETURNING job_id`,
        ).all(cycleId, JSON.stringify(ids)) as { job_id: number }[];
        if (deferred.length) {
          sql(
            `DELETE FROM daily_run_preparations WHERE cycle_id = ?
             AND job_id IN (SELECT value FROM json_each(?))`,
          ).run(cycleId, JSON.stringify(deferred.map((row) => row.job_id)));
          const toFound = sql(
            `SELECT j.id FROM jobs j
             WHERE j.id IN (SELECT value FROM json_each(?))
               AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)`,
          ).all(JSON.stringify(deferred.map((row) => row.job_id))) as {
            id: number;
          }[];
          if (toFound.length) {
            store.moveJobs({
              selection: { ids: toFound.map((row) => row.id) },
              to: "found",
            });
          }
        }
      });
    },

    fitContextFingerprint(): string | null {
      const row = sql("SELECT fingerprint FROM fit_context WHERE id=1").get();
      return typeof row?.fingerprint === "string" ? row.fingerprint : null;
    },

    waveResumeWork(cycleId: string, ids: readonly number[]) {
      const rows = sql(
        `SELECT d.job_id, r.state, r.error FROM daily_run_shortlist d
         LEFT JOIN resumes r ON r.job_id = d.job_id
         WHERE d.cycle_id = ? AND d.job_id IN (SELECT value FROM json_each(?))
           AND (r.job_id IS NULL OR r.state IN ('queued', 'writing'))`,
      ).all(cycleId, JSON.stringify(ids)) as {
        job_id: number;
        state: string | null;
        error: string | null;
      }[];
      const rejected = new Set<number>();
      for (const row of rows) {
        if (
          row.state === "queued" &&
          row.error === NESTOR_REQUEST_REJECTED_MESSAGE
        )
          rejected.add(row.job_id);
      }
      return { pending: rows.length - rejected.size, rejected };
    },

    /**
     * Promotes specific unlocked `found` jobs whose cached fit is factually
     * stale (e.g., expired posting deadline, scorer/timezone context upgrade,
     * or newly observed availability/feed evidence) into the immediate fit
     * queue without waking the unseen backlog.
     */
    requestStaleFits(ids: readonly number[]): number[] {
      if (!ids.length) return [];
      const promoted = store.transaction(() =>
        (
          sql(
            `UPDATE jobs AS j SET fit_stale = 1
             WHERE j.stage = 'found'
               AND j.fit_stale = 0
               AND NOT ${FIT_LOCKED_JOB}
               AND j.hide_owner IS NOT 'closed_listing'
               AND j.id IN (SELECT value FROM json_each(?))
             RETURNING id`,
          ).all(JSON.stringify(ids)) as { id: number }[]
        ).map((row) => row.id),
      );
      if (promoted.length) {
        store.notify({
          cause: "fit",
          stages: ["found"],
          ids: promoted,
          searchId: null,
        });
      }
      return promoted;
    },

    /**
     * Retires owned wave jobs whose pre-writer verification already failed
     * with a non-recoverable posting verdict (closed, place, not_a_listing,
     * person_exclusion, mismatch). Records their outcome in
     * `daily_run_preparations` and clears Daily ownership (`cycle_id = NULL`)
     * so they neither consume remaining wave cap slots nor get re-picked on
     * subsequent Daily cycles while keeping the failed job visible for explicit
     * human review or Rewrite.
     */
    retireFailedWavePreparations(
      cycleId: string,
      ids: readonly number[],
    ): number[] {
      if (!ids.length) return [];
      return store.transaction(() => {
        const rows = sql(
          `SELECT d.job_id, r.posting_result_json, r.error
           FROM daily_run_shortlist d
           JOIN resumes r ON r.job_id = d.job_id
           WHERE d.cycle_id = ?
             AND d.job_id IN (SELECT value FROM json_each(?))
             AND r.state = 'failed'
             AND r.recoverable_read = 0`,
        ).all(cycleId, JSON.stringify(ids)) as Array<{
          job_id: number;
          posting_result_json: string | null;
          error: string | null;
        }>;
        const retired: number[] = [];
        for (const row of rows) {
          const posting = readResumePostingResult(
            row.posting_result_json,
            row.error,
          );
          if (!posting) continue;
          sql(
            `INSERT INTO daily_run_preparations (cycle_id, job_id, reason, detail)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (cycle_id, job_id) DO UPDATE SET
               reason = COALESCE(daily_run_preparations.reason, excluded.reason),
               detail = COALESCE(daily_run_preparations.detail, excluded.detail)`,
          ).run(cycleId, row.job_id, posting.category, posting.reason);
          sql(
            `UPDATE daily_run_shortlist SET cycle_id = NULL
             WHERE job_id = ? AND cycle_id = ?`,
          ).run(row.job_id, cycleId);
          retired.push(row.job_id);
        }
        return retired;
      });
    },
  };
}
