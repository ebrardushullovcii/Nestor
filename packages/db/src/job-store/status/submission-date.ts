import type { JobStore } from "../shared/store";

/** Read submission evidence without initializing the application workflow. */
export function readJobSubmissionDate(
  store: JobStore,
  jobId: number,
): string | null {
  const row = store
    .sql("SELECT submitted_at FROM applications WHERE job_id=?")
    .get(jobId);
  return typeof row?.submitted_at === "number"
    ? new Date(row.submitted_at).toISOString()
    : null;
}
