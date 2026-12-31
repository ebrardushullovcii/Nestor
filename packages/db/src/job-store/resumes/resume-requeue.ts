import type { ResumeContext } from "./resume-context";
import type { ResumeStore } from "./resume-store-types";
export function resumeRequeue(
  context: Pick<
    ResumeContext,
    | "store"
    | "sql"
    | "activeLeases"
    | "clearLease"
    | "leaseMatchesRow"
    | "nextStamp"
    | "read"
    | "changed"
  >,
): Pick<ResumeStore, "requeue" | "parkWriting"> {
  const {
    store,
    sql,
    activeLeases,
    clearLease,
    leaseMatchesRow,
    nextStamp,
    read,
    changed,
  } = context;
  return {
    requeue(jobId, lease) {
      store.transaction(() => {
        if (jobId === undefined) {
          const activeIds = JSON.stringify([...activeLeases.keys()]);
          const activeRows = sql(
            `SELECT r.job_id FROM resumes r
             JOIN jobs j ON j.id = r.job_id
             WHERE r.state = 'writing'
               AND j.stage IN ('shortlisted', 'resume')
               AND r.job_id NOT IN (SELECT value FROM json_each(?))`,
          ).all(activeIds) as { job_id: number }[];
          const orphanWithDraft = sql(
            `SELECT r.job_id FROM resumes r
             JOIN jobs j ON j.id = r.job_id
             WHERE r.state IN ('writing', 'queued')
               AND j.stage NOT IN ('shortlisted', 'resume')
               AND r.draft_json IS NOT NULL
               AND r.job_id NOT IN (SELECT value FROM json_each(?))`,
          ).all(activeIds) as { job_id: number }[];
          const orphanEmpty = sql(
            `SELECT r.job_id FROM resumes r
             JOIN jobs j ON j.id = r.job_id
             WHERE r.state IN ('writing', 'queued')
               AND j.stage NOT IN ('shortlisted', 'resume')
               AND r.draft_json IS NULL
               AND r.job_id NOT IN (SELECT value FROM json_each(?))`,
          ).all(activeIds) as { job_id: number }[];
          if (
            activeRows.length === 0 &&
            orphanWithDraft.length === 0 &&
            orphanEmpty.length === 0
          ) {
            return;
          }
          const now = Date.now();
          if (activeRows.length > 0) {
            const ids = activeRows.map((row) => row.job_id);
            sql(
              `UPDATE resumes
               SET state = 'queued',
                   updated_at = CASE WHEN ? > updated_at THEN ? ELSE updated_at + 1 END
               WHERE state = 'writing'
                 AND job_id IN (SELECT value FROM json_each(?))`,
            ).run(now, now, JSON.stringify(ids));
            store.notify({
              cause: "resume",
              stages: ["shortlisted"],
              ids,
              searchId: null,
            });
          }
          if (orphanWithDraft.length > 0) {
            sql(
              `UPDATE resumes
               SET state = 'ready', error = NULL
               WHERE state IN ('writing', 'queued')
                 AND draft_json IS NOT NULL
                 AND job_id IN (SELECT value FROM json_each(?))`,
            ).run(JSON.stringify(orphanWithDraft.map((row) => row.job_id)));
          }
          if (orphanEmpty.length > 0) {
            sql(
              `DELETE FROM resumes
               WHERE state IN ('writing', 'queued')
                 AND draft_json IS NULL
                 AND job_id IN (SELECT value FROM json_each(?))`,
            ).run(JSON.stringify(orphanEmpty.map((row) => row.job_id)));
          }
          return;
        }
        const row = read(jobId);
        if (!leaseMatchesRow(row, lease)) {
          if (lease) clearLease(jobId, lease);
          return;
        }
        const now = nextStamp(row!.updated_at);
        const result = sql(
          "UPDATE resumes SET state = 'queued', updated_at = ? WHERE job_id = ? AND state = 'writing'",
        ).run(now, jobId);
        clearLease(jobId, lease);
        if (Number(result.changes) > 0) changed(jobId);
      });
    },

    parkWriting(jobId, error, lease) {
      store.transaction(() => {
        const row = read(jobId);
        if (!leaseMatchesRow(row, lease)) {
          if (lease) clearLease(jobId, lease);
          return;
        }
        const now = nextStamp(row!.updated_at);
        const result = sql(
          `UPDATE resumes SET state = 'queued', error = ?, updated_at = ?
           WHERE job_id = ? AND state = 'writing'`,
        ).run(error, now, jobId);
        clearLease(jobId, lease);
        if (Number(result.changes) > 0) changed(jobId);
      });
    },
  };
}
