import { queueBlockers } from "./application-queue-blockers";
import { queueApplications } from "./application-queue-writes";
import { queueEmployerNotices, queueSkips } from "./application-queue-report";
import {
  ApplicationApplyModeSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  ApplyJobsInputSchema,
  JobSelectionSchema,
  type JobSelectionInput,
  type ApplicationApplyMode,
  type ApplicationAutomationMode,
  type ApplyJobsInput,
  type ApplyJobsQueueResult,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { toFilterSql } from "../../jobs/list/job-list-filter";
import {
  CAN_QUEUE_BULK_APPLICATION,
  HAS_APPLY_READY_RESUME,
} from "../../resumes/resumes";
import type { ApplicationContext } from "../preparation/application-context";
export function applicationQueue(
  context: Pick<ApplicationContext, "store" | "sql" | "changed">,
) {
  const { store, sql, changed } = context;
  return {
    /** Resolves a chat instruction once, so later arrivals cannot widen it. */
    selectedJobIds(input: JobSelectionInput): number[] {
      const selection = JobSelectionSchema.parse(input);
      if ("ids" in selection) return [...new Set(selection.ids)];
      if (!APPLY_FILTER_STAGES.has(selection.filter.stage))
        throw new Error("Apply takes the To review or Approved filter.");
      const filter = toFilterSql(selection.filter);
      return (
        sql(`SELECT j.id FROM jobs j WHERE ${filter.where}
        AND j.id NOT IN (SELECT value FROM json_each(?)) ORDER BY j.id`).all(
          ...filter.params,
          JSON.stringify(selection.except),
        ) as { id: number }[]
      ).map((row) => row.id);
    },
    /** Queues jobs with a ready resume; the browser runner consumes these rows separately. */
    applyJobs(
      input: ApplyJobsInput,
      requestedMode: ApplicationApplyMode = DEFAULT_APPLICATION_APPLY_MODE,
      instruction?: { conversationId: string; mode: ApplicationAutomationMode },
      options?: { maxApplicationsPerEmployerPerWeek?: number | null },
    ): ApplyJobsQueueResult {
      const mode = ApplicationApplyModeSchema.parse(requestedMode);
      const { selection, bulk, skipEmployersWithOpenNeedsYou, quietNeedsYou } =
        ApplyJobsInputSchema.parse(input);
      if (
        !("ids" in selection) &&
        !APPLY_FILTER_STAGES.has(selection.filter.stage)
      ) {
        throw new Error("Apply takes the To review or Approved filter.");
      }
      const selected = "ids" in selection ? [...new Set(selection.ids)] : null;
      const isBulkWave = Boolean(bulk) || !("ids" in selection);
      const filter =
        "ids" in selection
          ? {
              where: "j.id IN (SELECT value FROM json_each(?))",
              params: [JSON.stringify(selected)],
            }
          : toFilterSql(selection.filter);
      const where =
        "ids" in selection
          ? filter.where
          : `${filter.where} AND j.id NOT IN (SELECT value FROM json_each(?))`;
      const params: SQLInputValue[] = [
        ...filter.params,
        ...("ids" in selection ? [] : [JSON.stringify(selection.except)]),
      ];
      const bulkWhere = `${where} AND ${CAN_QUEUE_BULK_APPLICATION}`;
      // Chat reports every requested id, including protected rows. Bulk queue
      // eligibility still applies to the write, regardless of how ids arrived.
      const reportAllIds =
        selected !== null && (!bulk || instruction !== undefined);
      const matchingWhere = bulk && !reportAllIds ? bulkWhere : where;
      // An explicit retry can include a job with a recorded stop.
      const queueWhere = selected && !bulk ? where : bulkWhere;
      return store.transaction(() => {
        const now = Date.now();
        const count = (condition: string) =>
          (
            sql(`SELECT count(*) AS n FROM jobs j WHERE ${condition}`).get(
              ...params,
            ) as { n: number }
          ).n;
        const total = reportAllIds ? selected.length : count(matchingWhere);
        const ready = count(`${matchingWhere} AND ${HAS_APPLY_READY_RESUME}`);
        const blockers = queueBlockers({
          store,
          sql,
          now,
          options,
          isBulkWave,
          skipEmployersWithOpenNeedsYou,
          queueWhere,
          params,
        });
        const result = queueApplications({
          ...blockers,
          sql,
          now,
          isBulkWave,
          quietNeedsYou,
          queueWhere,
          params,
          mode,
          instruction,
        });
        const queued = result.length;
        const queuedJobIds = result.map((row) => row.job_id);
        const employerNeedsYouNotices = queueEmployerNotices(
          sql,
          queuedJobIds,
          blockers.openEmployerRows,
        );
        const skipped = queueSkips({
          ...blockers,
          sql,
          queuedJobIds,
          queued,
          total,
          reportAllIds,
          matchingWhere,
          selected,
          params,
        });
        if (queued > 0)
          changed(queuedJobIds.length <= 200 ? queuedJobIds : null);
        return {
          queued,
          unchanged: ready - queued,
          notReady: total - ready,
          queuedJobIds,
          skipped,
          ...(employerNeedsYouNotices.length > 0
            ? { employerNeedsYouNotices }
            : {}),
        };
      });
    },
  };
}

/** Apply's filter choices: one Shortlisted tab, exactly as stored. */
const APPLY_FILTER_STAGES: ReadonlySet<string> = new Set([
  "shortlisted",
  "resume",
]);
