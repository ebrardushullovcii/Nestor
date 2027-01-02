import type {
  EarlierApplication,
  MailDateRange,
  ReplyCheckAmbiguous,
  ReplyCheckFinding,
  ReplyCheckState,
  TrackerReplyChange,
  TrackerReplySource,
} from "@nestor/contracts";
import type { createRowUndo } from "../shared/row-undo";
import { applyReplyFindings } from "./replies/apply-findings";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/dates";
import {
  isReplyMessageProcessed,
  type ReplyFingerprintInput,
} from "./replies/reply-fingerprints";
import { trackerStatusSource } from "./replies/stored-events";
import {
  readReplyCheckState,
  saveReplyCheckState,
  reviewReplyChanges,
} from "./replies/check-state";
import {
  readReplyCheckMemory,
  saveReplyCheckMemory,
} from "./replies/check-memory";
import {
  eligibleApplicationsForReplyCheck,
  recordMailboxReceipts,
} from "./replies/eligible-applications";
import {
  readEarlierApplications,
  readEarlierMailRead,
  recordEarlierApplications,
  saveEarlierMailRead,
} from "../shared/earlier-applications";
import {
  readAssignedPossibleMatchUndo,
  restoreAssignedPossibleMatch,
} from "./replies/assigned-undo";
import {
  recordAmbiguousReplies,
  resolvePossibleMatch,
} from "./replies/possible-matches";
import type { createTrackerNotices } from "./notices";
import type { RowRecord } from "./rows";

/** What the reply check found, and undoing it. */
export function createTrackerReplyChecks(
  store: JobStore,
  {
    undo,
    invalidateEmployerFitsForJobs,
    changed,
  }: {
    undo: ReturnType<typeof createRowUndo>;
    invalidateEmployerFitsForJobs: ReturnType<
      typeof createTrackerNotices
    >["invalidateEmployerFitsForJobs"];
    changed: ReturnType<typeof createTrackerNotices>["changed"];
  },
) {
  const { sql } = store;

  return {
    replyChanges(recentAutomatic?: number): TrackerReplyChange[] {
      return sql(
        `SELECT c.undo_id AS undoId, c.job_id AS jobId, u.at, j.title, j.company,
                c.status_before AS statusBefore, c.status_after AS statusAfter,
                c.outcome, c.automatic = 1 AS automatic, c.assigned = 1 AS assigned,
                c.source, t.status, t.status_source, t.status_reply_source
         FROM tracker_reply_changes c
         JOIN tracker_undo u ON c.undo_id = u.id
         JOIN jobs j ON c.job_id = j.id
         LEFT JOIN tracker t ON t.job_id = c.job_id
         ${recentAutomatic === undefined ? "" : "WHERE c.automatic = 1 AND c.assigned = 0"}
         ORDER BY c.undo_id DESC, c.job_id DESC LIMIT ?`,
      )
        .all(recentAutomatic ?? -1)
        .map(
          ({
            status,
            status_source,
            status_reply_source,
            assigned,
            ...row
          }) => ({
            ...row,
            at: toIso(row.at as number),
            automatic: row.automatic === 1,
            ...(assigned === 1 ? { assigned: true } : {}),
            ...(status === null
              ? {}
              : {
                  currentStatus: status,
                  currentStatusSource: trackerStatusSource(
                    status_source as RowRecord["status_source"],
                    status_reply_source as RowRecord["status_reply_source"],
                  ),
                }),
          }),
        ) as TrackerReplyChange[];
    },
    undoChange(id: number, onlyJobId?: number) {
      return store.transaction(() => {
        const items = undo.changes(id);
        const affectedJobIds = [
          ...new Set(
            items
              .filter(
                (item) =>
                  item.target.table === "tracker" ||
                  item.target.table === "tracker_events",
              )
              .map((item) => item.before?.job_id ?? item.after?.job_id)
              .filter((jobId): jobId is number => typeof jobId === "number"),
          ),
        ];
        // Read before undo.undo deletes the tracker_undo row (ON DELETE CASCADE).
        const assignedUndo = readAssignedPossibleMatchUndo(store, id);
        const result = undo.undo(id, onlyJobId);
        if (onlyJobId !== undefined) {
          sql(
            "DELETE FROM tracker_reply_changes WHERE undo_id = ? AND job_id = ?",
          ).run(id, onlyJobId);
        }
        if (
          result.changed > 0 &&
          assignedUndo &&
          (onlyJobId === undefined || affectedJobIds.includes(onlyJobId))
        ) {
          restoreAssignedPossibleMatch(store, assignedUndo);
        }
        if (result.changed > 0 && affectedJobIds.length > 0) {
          invalidateEmployerFitsForJobs(
            onlyJobId === undefined ? affectedJobIds : [onlyJobId],
          );
        }
        return result;
      });
    },

    replyCheckStatus(): ReplyCheckState {
      return readReplyCheckState(store);
    },

    saveReplyCheckStatus(state: ReplyCheckState): ReplyCheckState {
      return saveReplyCheckState(store, state);
    },

    eligibleApplicationsForReplyCheck(jobIds?: readonly number[]) {
      return eligibleApplicationsForReplyCheck(store, jobIds);
    },

    replyCheckMemory() {
      return readReplyCheckMemory(store);
    },

    saveReplyCheckMemory(input: {
      mailboxUrl: string | null;
      fullCheckStartedAt: string | null;
    }): void {
      saveReplyCheckMemory(store, input);
    },

    /** Applications sent outside this copy of Nestor, and the days whose mail was read for them. */
    earlierApplications() {
      return {
        known: readEarlierApplications(sql),
        mailRead: readEarlierMailRead(sql),
      };
    },

    /** Keeps applications the mailbox shows were sent elsewhere; returns how many were new. */
    recordEarlierApplications(
      applications: readonly EarlierApplication[],
      mailRead: readonly MailDateRange[],
      now: number,
    ): number {
      const added = store.transaction(() => {
        saveEarlierMailRead(sql, mailRead);
        return recordEarlierApplications(sql, applications, now);
      });
      if (added > 0)
        store.notify({
          cause: "tracker",
          stages: ["found", "shortlisted", "resume"],
          ids: null,
          searchId: null,
        });
      return added;
    },

    isReplyMessageProcessed(
      finding: ReplyFingerprintInput,
      timeZone?: string,
      source: TrackerReplySource = "mailbox",
    ) {
      return isReplyMessageProcessed(store, finding, timeZone, source);
    },

    /** What a mailbox check found for sent applications' receipt emails. */
    recordMailboxReceipts(
      input: Parameters<typeof recordMailboxReceipts>[1],
    ): number {
      return recordMailboxReceipts(store, input);
    },

    recordAmbiguousReplies(input: {
      items: readonly ReplyCheckAmbiguous[];
      timeZone?: string;
      now?: number;
    }) {
      return recordAmbiguousReplies(store, input);
    },

    /** Assigns an unattributed reply to one of its roles (with Undo), or dismisses it (jobId null). */
    resolvePossibleMatch(
      id: number,
      jobId: number | null,
      options?: number | { now?: number; keepCurrentStatus?: boolean },
    ) {
      const normalized =
        typeof options === "number" ? { now: options } : (options ?? {});
      return resolvePossibleMatch(
        store,
        undo,
        { invalidateEmployerFitsForJobs, changed },
        {
          id,
          jobId,
          ...(normalized.now === undefined ? {} : { now: normalized.now }),
          ...(normalized.keepCurrentStatus === undefined
            ? {}
            : { keepCurrentStatus: normalized.keepCurrentStatus }),
        },
      );
    },

    reviewReplyChanges(through: number): ReplyCheckState {
      return reviewReplyChanges(store, through);
    },

    applyReplyFindings(input: {
      findings: readonly ReplyCheckFinding[];
      automatic?: boolean;
      now?: number;
      timeZone?: string;
      /** "board" for a signed-in job board's application statuses; default "mailbox". */
      source?: TrackerReplySource;
    }) {
      return applyReplyFindings(
        store,
        undo,
        { invalidateEmployerFitsForJobs, changed },
        input,
      );
    },
  };
}
