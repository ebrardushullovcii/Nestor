import { JobFitHistoryEntrySchema, type JobStage } from "@nestor/contracts";
import { syncFitContext } from "../../fit/fit";
import { readFitHistory, recordFitChange } from "../../fit/fit-history";
import { normalizeSyncedEmployerLocation } from "../../postings/listing-text-normalize";
import type { JobStore } from "../../shared/store";
import { syncListingCardRecordFingerprint } from "../found/listing-card-evidence";
import { saveJobFits } from "./save-job-fits";

type JobFitStore = Pick<
  JobStore,
  | "fitHistory"
  | "recordFitHistory"
  | "setFit"
  | "recordEmployerPageLocation"
  | "syncFitContext"
>;

/** How well each saved job fits, and the facts that judgment rests on. */
export function jobFitStore(
  context: Pick<JobStore, "sql" | "transaction" | "notify">,
): JobFitStore {
  const { sql, transaction, notify } = context;
  return {
    fitHistory: (jobId) => readFitHistory(sql, jobId),
    recordFitHistory(entries) {
      return transaction(() => {
        let inserted = 0;
        for (const entry of entries)
          inserted += recordFitChange(
            sql,
            JobFitHistoryEntrySchema.parse(entry),
          );
        if (inserted)
          notify({
            cause: "fit",
            stages: ["found", "hidden"],
            ids: null,
            searchId: null,
          });
        return inserted;
      });
    },
    setFit: (updates) => saveJobFits(context, updates),

    recordEmployerPageLocation(jobId, evidence) {
      transaction(() => {
        const fact = JSON.stringify(evidence);
        const changed = sql(
          `UPDATE job_details
           SET facts_json = json_set(
             facts_json,
             '$.listingLocation',
             COALESCE(
               json_extract(facts_json, '$.listingLocation'),
               (SELECT location FROM jobs WHERE id = job_details.job_id)
             ),
             '$.employerPageLocation',
             json(?)
           )
           WHERE job_id=? AND json_extract(facts_json, '$.employerPageLocation') IS NOT json(?)`,
        ).run(fact, jobId, fact);
        if (!changed.changes) return;
        const syncedLocation = normalizeSyncedEmployerLocation(evidence);
        const fitStaleExpr = `CASE
          WHEN stage IN ('shortlisted', 'resume', 'applied')
            OR EXISTS (
              SELECT 1 FROM applications a
              WHERE a.job_id = jobs.id
                AND (
                  a.submitted_at IS NOT NULL
                  OR a.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready', 'submitted', 'uncertain')
                )
            ) THEN 0
          WHEN hide_owner = 'closed_listing' THEN fit_stale
          WHEN fit_stale = 5 THEN 5
          ELSE 1
        END`;
        // A replacement quote without a concise label retires the previous
        // employer label. The listing evidence remains independently available.
        const { stage } = sql(
          `UPDATE jobs
           SET location = coalesce(?, (
                 SELECT json_extract(facts_json, '$.listingLocation')
                 FROM job_details WHERE job_id = jobs.id
               ), location),
               location_fit_pending = 1, fit_stale = ${fitStaleExpr}
           WHERE id = ? RETURNING stage`,
        ).get(syncedLocation, jobId) as { stage: JobStage };
        syncListingCardRecordFingerprint(sql, jobId);
        notify({ cause: "fit", stages: [stage], ids: [jobId], searchId: null });
      });
    },

    syncFitContext(fingerprint, scoringFingerprint, legacyContext) {
      return transaction(() => {
        const changed = syncFitContext(
          sql,
          fingerprint,
          scoringFingerprint,
          legacyContext,
        );
        if (changed)
          notify({
            cause: "fit",
            stages: ["found", "hidden"],
            ids: null,
            searchId: null,
          });
        return changed;
      });
    },
  };
}
