import {
  type JobFit,
  type JobFitUpdate,
  type JobHideOwner,
  type JobStage,
} from "@nestor/contracts";
import { recordFitChange } from "../../fit/fit-history";
import { ACTIVE_OR_OPEN_APPLICATION } from "../../fit/fit-rules";
import type { JobStore } from "../../shared/store";
import { CHANGE_ID_LIMIT } from "../list/job-moves";

/**
 * Builds the human-readable Hidden explanation for a Fit-confirmed blocked job
 * directly from the Fit model's eligibility judgment. Guaranteed never to start
 * with `Closed:` so closure terminal checks stay distinct from eligibility.
 */
function ineligibleStageNote(fit: Omit<JobFit, "scoredAt">): string {
  const reason =
    fit.eligibility?.explanation?.trim() ||
    fit.eligibility?.quote?.trim() ||
    fit.summary?.trim();
  if (!reason) {
    return "Not eligible: this listing's location or work authorization requirements do not match your profile.";
  }
  return /^not eligible\s*:/iu.test(reason)
    ? reason
    : `Not eligible: ${reason}`;
}

/** Saves what the Fit model concluded, and hides or shows the jobs it settles. */
export function saveJobFits(
  {
    sql,
    transaction,
    notify,
  }: Pick<JobStore, "sql" | "transaction" | "notify">,
  updates: readonly JobFitUpdate[],
): void {
  if (updates.length === 0) return;
  transaction(() => {
    const now = new Date().toISOString();
    const stageOf = sql(
      "SELECT stage, hide_owner, fit_json FROM jobs JOIN job_details ON job_id=id WHERE id = ?",
    );
    const setRow = sql(
      "UPDATE jobs SET fit_score = ?, fit_summary = ?, fit_short = ?, fit_stale=0, location_fit_pending=0 WHERE id = ?",
    );
    const setDetail = sql(
      "UPDATE job_details SET fit_json = ? WHERE job_id = ?",
    );
    // The Fit model concluded the vacancy is closed: carry that out the
    // way closeFoundUrls does. Never move a job the person placed, a job
    // past found, or one with an active or submitted application.
    const retireClosed = sql(
      `UPDATE jobs SET closed_from_stage = 'found', stage = 'hidden', hide_owner = 'closed_listing', stage_at = ?, stage_note = 'Closed: this vacancy is no longer accepting applications.'
           WHERE id = ?
             AND (stage = 'found' OR (stage = 'hidden' AND hide_owner IN ('age_retention', 'ineligible_listing')))
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = jobs.id AND ${ACTIVE_OR_OPEN_APPLICATION})`,
    );
    // The Fit model concluded eligibility is blocked: retire unlocked Found
    // (or age_retention) jobs into Hidden under `ineligible_listing`, and
    // restore them cleanly back to Found if a later rescore clears the block.
    // Never override an explicit user restore ("Show again") from ineligible_listing.
    const retireIneligible = sql(
      `UPDATE jobs SET stage = 'hidden', hide_owner = 'ineligible_listing', stage_at = ?, stage_note = ?
           WHERE id = ?
             AND (stage = 'found' OR (stage = 'hidden' AND hide_owner = 'age_retention'))
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = jobs.id AND ${ACTIVE_OR_OPEN_APPLICATION})
             AND NOT EXISTS (
               SELECT 1 FROM job_move_items i
               JOIN job_moves m ON m.id = i.move_id
               WHERE i.job_id = jobs.id
                 AND m.to_stage = 'found'
                 AND i.from_stage = 'hidden'
                 AND i.from_hide_owner = 'ineligible_listing'
             )`,
    );
    const refreshIneligibleNote = sql(
      `UPDATE jobs SET stage_note = ?
           WHERE id = ?
             AND stage = 'hidden'
             AND hide_owner = 'ineligible_listing'
             AND stage_note IS NOT ?
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = jobs.id AND ${ACTIVE_OR_OPEN_APPLICATION})`,
    );
    const restoreIneligible = sql(
      `UPDATE jobs SET stage = 'found', hide_owner = NULL, stage_at = ?, stage_note = NULL
           WHERE id = ?
             AND stage = 'hidden'
             AND hide_owner = 'ineligible_listing'
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = jobs.id AND ${ACTIVE_OR_OPEN_APPLICATION})`,
    );
    const stages = new Set<JobStage>();
    const ids: number[] = [];
    const stageChangedIds: number[] = [];
    for (const { id, scoredAt, ...fit } of updates) {
      const row = stageOf.get(id) as
        | {
            stage: JobStage;
            hide_owner: JobHideOwner | null;
            fit_json: string | null;
          }
        | undefined;
      if (!row) continue;
      const serialized = JSON.stringify({
        ...fit,
        scoredAt: scoredAt ?? now,
      });
      if (row.fit_json)
        recordFitChange(sql, {
          jobId: id,
          before: JSON.parse(row.fit_json) as JobFit,
          after: JSON.parse(serialized) as JobFit,
        });
      setRow.run(
        fit.score,
        fit.summary || null,
        // Only beside its own summary.
        fit.summary && fit.short ? fit.short : null,
        id,
      );
      setDetail.run(serialized, id);
      stages.add(row.stage);
      ids.push(id);
      const nowMs = Date.now();
      if (fit.closed) {
        if (retireClosed.run(nowMs, id).changes) stageChangedIds.push(id);
      } else if (fit.eligibility?.assessment === "blocked") {
        const note = ineligibleStageNote(fit);
        if (retireIneligible.run(nowMs, note, id).changes) {
          stageChangedIds.push(id);
        } else {
          refreshIneligibleNote.run(note, id, note);
        }
      } else if (
        row.stage === "hidden" &&
        row.hide_owner === "ineligible_listing" &&
        restoreIneligible.run(nowMs, id).changes
      ) {
        stageChangedIds.push(id);
      }
    }
    notify({
      cause: "fit",
      stages: [...stages],
      ids: ids.length > CHANGE_ID_LIMIT ? null : ids,
      searchId: null,
    });
    if (stageChangedIds.length)
      notify({
        cause: "stage",
        stages: ["found", "hidden"],
        ids: stageChangedIds.length > CHANGE_ID_LIMIT ? null : stageChangedIds,
        searchId: null,
      });
  });
}
