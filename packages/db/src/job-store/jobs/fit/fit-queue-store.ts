import {
  backgroundFitJobIds,
  fitSummary,
  requestDeferredFits,
  restoreAgeHidden,
  unscoredJobIds,
} from "../../fit/fit";
import {
  deferredFitCount,
  fitCounts,
  restoreAgeHiddenUrls,
} from "../../fit/fit-counts";
import {
  hasSavedJobsToRescore,
  previewSavedJobsRescore,
  queueSavedJobsRescore,
} from "../../fit/fit-rescore";
import type { JobStore } from "../../shared/store";
import { recordActiveFeedRead } from "../found/active-feed-evidence";
import { CHANGE_ID_LIMIT } from "../list/job-moves";
import { selectedFitIds } from "./selected-fit";

type FitQueueStore = Pick<
  JobStore,
  | "requestDeferredFits"
  | "fitCounts"
  | "deferredFitCount"
  | "fitRevision"
  | "fitSummary"
  | "hasSavedJobsToRescore"
  | "previewSelectedFits"
  | "queueSelectedFits"
  | "previewSavedJobsRescore"
  | "queueSavedJobsRescore"
  | "restoreAgeHidden"
  | "restoreAgeHiddenUrls"
  | "recordActiveFeedRead"
  | "unscoredJobIds"
  | "backgroundFitJobIds"
>;

/** Which saved jobs wait for a score or a recheck, and what puts them there. */
export function fitQueueStore(
  {
    sql,
    transaction,
    notify,
  }: Pick<JobStore, "sql" | "transaction" | "notify">,
  fitEvidenceRevision: () => number,
): FitQueueStore {
  return {
    requestDeferredFits: (ids) => requestDeferredFits(sql, ids),
    fitCounts: () => fitCounts(sql),
    deferredFitCount: () => deferredFitCount(sql),
    fitRevision: () => {
      const profileRevision = sql(
        `SELECT version || ':' || coalesce((SELECT ai_behavior_job_search_remote_counts_as_any_location FROM profile_settings WHERE id=1),'') AS revision FROM profile_revision WHERE id=1`,
      ).get()?.revision;
      return `${String(profileRevision ?? "")}:${fitEvidenceRevision()}`;
    },
    fitSummary: (floor) => fitSummary(sql, floor),
    hasSavedJobsToRescore: (scope, ids) =>
      hasSavedJobsToRescore(sql, scope, ids),
    previewSelectedFits(selection, route) {
      const ids = selectedFitIds(sql, selection);
      return { ...previewSavedJobsRescore(sql, "found", route, ids), ids };
    },
    queueSelectedFits(ids) {
      return transaction(() => {
        const eligible = selectedFitIds(sql, { ids: [...ids] });
        if (eligible.length) {
          const result = queueSavedJobsRescore(sql, "found", eligible);
          if (result.stages.length)
            notify({
              cause: "fit",
              stages: result.stages,
              ids: null,
              searchId: null,
            });
        }
        return eligible;
      });
    },
    previewSavedJobsRescore: (scope = "found", route) =>
      previewSavedJobsRescore(sql, scope, route),
    queueSavedJobsRescore(scope = "found") {
      return transaction(() => {
        const result = queueSavedJobsRescore(sql, scope);
        if (result.queued > 0) {
          notify({
            cause: "fit",
            stages: result.stages,
            ids: null,
            searchId: null,
          });
        }
        return {
          queued: result.queued,
          alreadyQueued: result.alreadyQueued,
        };
      });
    },
    restoreAgeHidden(cutoff) {
      return transaction(() => {
        const n = restoreAgeHidden(sql, cutoff);
        if (n)
          notify({
            cause: "stage",
            stages: ["found", "hidden"],
            ids: null,
            searchId: null,
          });
        return n;
      });
    },
    restoreAgeHiddenUrls(urls) {
      if (!urls.length) return { restoredIds: [], needsFitIds: [] };
      return transaction(() => {
        const result = restoreAgeHiddenUrls(sql, urls);
        if (result.restoredIds.length)
          notify({
            cause: "stage",
            stages: ["found", "hidden"],
            ids: result.restoredIds,
            searchId: null,
          });
        return result;
      });
    },
    recordActiveFeedRead(input) {
      return transaction(() => {
        const result = recordActiveFeedRead(sql, input);
        if (result.changedJobIds.length) {
          notify({
            cause: "fit",
            stages: ["found", "hidden"],
            ids:
              result.changedJobIds.length > CHANGE_ID_LIMIT
                ? null
                : result.changedJobIds,
            searchId: null,
          });
        }
        return result;
      });
    },
    unscoredJobIds: (limit) => unscoredJobIds(sql, limit),
    backgroundFitJobIds: (limit) => backgroundFitJobIds(sql, limit),
  };
}
