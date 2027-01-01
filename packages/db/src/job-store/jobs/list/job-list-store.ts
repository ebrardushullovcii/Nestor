import {
  JobFilterSchema,
  JobListQuerySchema,
  type MoveJobsResult,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { countJobs, listJobs } from "./job-list";
import { getJob } from "./job-detail";
import { readStageCounts } from "./job-stage-counts";
import { searchPaletteJobs } from "./job-palette";
import {
  writeMove,
  writeStage,
  writeUndo,
  type MoveOutcome,
} from "./job-moves";
import { countSentInAll } from "../../status/application-status-reads";

type JobListStore = Pick<
  JobStore,
  | "listJobs"
  | "searchPalette"
  | "countJobs"
  | "getJob"
  | "getJobForFit"
  | "stageCounts"
  | "moveJobs"
  | "undoMove"
  | "setStage"
  | "jobOrigins"
>;

/** Reads the saved jobs and moves them between stages. */
export function jobListStore({
  sql,
  transaction,
  notify,
}: Pick<JobStore, "sql" | "transaction" | "notify">): JobListStore {
  const moveResult = (
    outcome: MoveOutcome,
    cause: "move" | "undo",
  ): MoveJobsResult => {
    notify({ cause, stages: outcome.stages, ids: outcome.ids, searchId: null });
    return {
      moveId: cause === "move" ? outcome.moveId : null,
      moved: outcome.moved,
      counts: readStageCounts(sql),
    };
  };

  return {
    listJobs: (query, stages) =>
      listJobs(sql, JobListQuerySchema.parse(query), stages),
    searchPalette: (text, perStage) => searchPaletteJobs(sql, text, perStage),
    countJobs: (filter, stages) =>
      countJobs(sql, JobFilterSchema.parse(filter), stages),
    getJob: (id) => getJob(sql, id),
    getJobForFit: (id) => getJob(sql, id, true),
    // The shell's counts: each stage, plus the status rule's own "sent in
    // all" when it differs from the applied stage, so the sidebar shows the
    // number Home does. Left out of a list page's counts, which are read
    // far more often.
    stageCounts: () => {
      const counts = readStageCounts(sql);
      const sentInAll = countSentInAll(sql);
      return sentInAll === counts.applied ? counts : { ...counts, sentInAll };
    },

    moveJobs({ selection, to }) {
      return transaction(() =>
        moveResult(writeMove(sql, selection, to, Date.now()), "move"),
      );
    },
    undoMove(moveId) {
      return transaction(() => moveResult(writeUndo(sql, moveId), "undo"));
    },
    setStage(ids, to) {
      if (ids.length === 0) return 0;
      return transaction(() => {
        const outcome = writeStage(sql, ids, to, Date.now());
        notify({
          cause: "stage",
          stages: outcome.stages,
          ids: outcome.ids,
          searchId: null,
        });
        return outcome.moved;
      });
    },

    jobOrigins(ids) {
      const origins = new Map<
        number,
        { sourceId: string | null; stageNote: string | null }
      >();
      for (const id of ids) {
        const row = sql(
          `SELECT j.stage_note AS stageNote,
             (SELECT s.source_id FROM job_sightings s WHERE s.job_id = j.id
              ORDER BY s.seen_at LIMIT 1) AS sourceId
           FROM jobs j WHERE j.id = ?`,
        ).get(id) as
          | { sourceId: string | null; stageNote: string | null }
          | undefined;
        if (row) origins.set(id, row);
      }
      return origins;
    },
  };
}
