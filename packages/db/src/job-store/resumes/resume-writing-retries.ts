import { resumeRequeue } from "./resume-requeue";
import { invalidateEmployerFits } from "../fit/employer-fits";

import type { ResumeContext } from "./resume-context";
import type { ResumeStore } from "./resume-store-types";
import {
  VERIFIED_LISTING_JSON,
  readResumeFailure,
  hasVerifiedListingMarker,
} from "./resume-row";
export function resumeWritingRetries(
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
): Pick<
  ResumeStore,
  "failWriting" | "listFailed" | "requeueFailed" | "requeue" | "parkWriting"
> {
  const { store, sql, clearLease, leaseMatchesRow, nextStamp, read, changed } =
    context;
  return {
    failWriting(jobId, error, lease, options) {
      store.transaction(() => {
        const row = read(jobId);
        if (!leaseMatchesRow(row, lease)) {
          if (lease) clearLease(jobId, lease);
          return;
        }
        const now = nextStamp(row!.updated_at);
        const recoverable = options?.recoverableRead ? 1 : 0;
        const storedMetadata = options?.postingResult
          ? options.postingResult
          : options?.failure
            ? {
                failure: options.failure,
                ...(options.failure.stage === "write" ||
                options.failure.verifiedListing
                  ? { verifiedListing: true }
                  : {}),
              }
            : null;
        const result = sql(
          `UPDATE resumes SET state = 'failed', error = ?, posting_result_json = ?, recoverable_read = ?, updated_at = ?
           WHERE job_id = ? AND state = 'writing'
             AND EXISTS (SELECT 1 FROM jobs j WHERE j.id = resumes.job_id AND j.stage <> 'applied')`,
        ).run(error, JSON.stringify(storedMetadata), recoverable, now, jobId);
        clearLease(jobId, lease);
        if (Number(result.changes) > 0) {
          changed(jobId);
          const postingResult = options?.postingResult;
          if (postingResult && !options?.recoverableRead) {
            if (
              postingResult.category === "place" ||
              postingResult.category === "person_exclusion" ||
              postingResult.category === "not_a_listing"
            ) {
              // Ensure returning this job to Found refreshes its stale fit score
              // against the newly recorded pre-writer outcome.
              sql(
                "UPDATE jobs SET location_fit_pending = 1 WHERE id = ? AND location_fit_pending = 0",
              ).run(jobId);
            }
            if (
              postingResult.category === "place" ||
              postingResult.category === "not_a_listing" ||
              (postingResult.category === "person_exclusion" &&
                postingResult.exclusionKind !== "duplicate")
            ) {
              const jobRow = sql("SELECT company FROM jobs WHERE id = ?").get(
                jobId,
              ) as { company: string } | undefined;
              if (jobRow?.company) {
                invalidateEmployerFits(store, jobRow.company);
              }
            }
          }
        }
      });
    },

    listFailed() {
      return (
        sql(
          `SELECT r.job_id, r.error, r.posting_result_json FROM resumes r JOIN jobs j ON j.id = r.job_id
           WHERE r.state = 'failed' AND j.stage = 'shortlisted'
           ORDER BY r.updated_at, r.job_id`,
        ).all() as {
          job_id: number;
          error: string | null;
          posting_result_json: string | null;
        }[]
      ).map((row) => {
        const failure = readResumeFailure(row.posting_result_json);
        return {
          jobId: row.job_id,
          error: row.error,
          ...(failure ? { failure } : {}),
        };
      });
    },

    requeueFailed(jobId, options) {
      return store.transaction(() => {
        const row = read(jobId);
        const now = nextStamp(row?.updated_at);
        const keepVerified =
          !options?.recheckPosting &&
          hasVerifiedListingMarker(row?.posting_result_json ?? null);
        const result = sql(
          `UPDATE resumes SET state = 'queued', error = NULL, posting_result_json = ?, recoverable_read = 0, updated_at = ?
           WHERE job_id = ? AND state = 'failed'`,
        ).run(keepVerified ? VERIFIED_LISTING_JSON : null, now, jobId);
        if (Number(result.changes) === 0) return false;
        if (options?.releaseDailyOwnership) {
          sql("DELETE FROM daily_run_shortlist WHERE job_id = ?").run(jobId);
          sql(
            "UPDATE applications SET daily_run_owned = 0 WHERE job_id = ? AND daily_run_owned = 1",
          ).run(jobId);
        }
        changed(jobId);
        return true;
      });
    },
    ...resumeRequeue(context),
  };
}
