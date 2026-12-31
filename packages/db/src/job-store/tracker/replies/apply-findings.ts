import {
  type ReplyCheckUpdateSummary,
  type TrackerReplySource,
  type TrackerStatus,
} from "@nestor/contracts";
import { createFindingEvents, type AppliedFinding } from "./finding-events";
import { recordFindingEvents } from "./finding-outcomes";
import {
  cancelInterviews,
  moveStatus,
  type FindingTrackerRow,
} from "./finding-status";
import type { createRowUndo } from "../../shared/row-undo";
import type { JobStore } from "../../shared/store";
import { replyEventTime, parseTimestamp } from "./reply-times";
import {
  replyFindingFingerprint,
  processedReplyRecord,
} from "./reply-fingerprints";

export interface ApplyReplyFindingsResult {
  updatedApplications: number;
  addedEvents: number;
  updatedEvents: number;
  updates: ReplyCheckUpdateSummary[];
  undoId: number | null;
  undoCount: number;
}

export type ReplyStoreDeps = {
  invalidateEmployerFitsForJobs: (jobIds: readonly number[]) => void;
  changed: (ids: number[] | null) => void;
};

export function applyReplyFindings(
  store: JobStore,
  undo: ReturnType<typeof createRowUndo>,
  deps: ReplyStoreDeps,
  input: {
    findings: readonly AppliedFinding[];
    automatic?: boolean;
    now?: number;
    /** The person's time zone, for the day a message arrived. */
    timeZone?: string;
    /**
     * Which check reported the findings: the signed-in mailbox (default), or
     * the application statuses a signed-in job board showed. Board findings
     * are recorded as such and deduplicated on the role and outcome.
     */
    source?: TrackerReplySource;
  },
): ApplyReplyFindingsResult {
  const { sql } = store;
  const now = input.now ?? Date.now();
  const source: TrackerReplySource = input.source ?? "mailbox";
  return store.transaction(() => {
    const change = undo.begin();
    const updatesByJob = new Map<number, ReplyCheckUpdateSummary>();
    const assignedJobIds = new Set<number>();
    const counts = { added: 0, updated: 0 };
    const recording = {
      store,
      change,
      source,
      now,
      timeZone: input.timeZone,
      counts,
    };
    const events = createFindingEvents(recording);

    for (const finding of input.findings) {
      const row = sql(
        `SELECT t.job_id, j.title, j.company, t.status, t.status_at,
                t.status_source, t.status_reply_source, t.manual_status_at, t.archived_at
         FROM tracker t
         JOIN jobs j ON j.id = t.job_id
         WHERE t.job_id = ?`,
      ).get(finding.jobId) as FindingTrackerRow | undefined;
      if (!row || row.status === "applying" || row.status === "not_sent") {
        continue;
      }

      const fingerprint = finding.assigned
        ? finding.assigned.fingerprint
        : replyFindingFingerprint(finding, input.timeZone, source);
      const processed = finding.assigned
        ? undefined
        : processedReplyRecord(store, finding, input.timeZone, source);
      if (processed) {
        // This transaction can already see earlier inserts in this batch.
        // Keep each reference to the same invite available to later moves
        // and cancellations, even when it came from a repeated message.
        if (
          processed.event_id !== null &&
          events.openInterview(processed.event_id, finding.jobId)
        ) {
          events.rememberKey(finding, processed.event_id);
        }
        continue;
      }

      const dueAtMs = parseTimestamp(finding.dueAt);
      // A message whose time the mailbox did not show keeps only what is
      // known about it, never the moment this check ran as its arrival.
      const arrival = finding.assigned
        ? finding.assigned.arrival
        : replyEventTime(finding, input.timeZone, now);
      const read = { finding, fingerprint, arrival, dueAtMs };
      recordFindingEvents(recording, events, read);
      cancelInterviews(recording, events, read);
      const statusBefore: TrackerStatus = row.status;
      const statusAfter = moveStatus(recording, row, read);

      if (finding.assigned) {
        assignedJobIds.add(finding.jobId);
      }
      const existingSummary = updatesByJob.get(finding.jobId);
      if (existingSummary) {
        existingSummary.statusAfter = statusAfter;
        existingSummary.statusChanged =
          existingSummary.statusBefore !== statusAfter;
        existingSummary.outcome = finding.outcome;
        existingSummary.eventTitles.push(finding.title);
      } else {
        updatesByJob.set(finding.jobId, {
          jobId: finding.jobId,
          company: row.company,
          title: row.title,
          outcome: finding.outcome,
          statusBefore,
          statusAfter,
          statusChanged: statusBefore !== statusAfter,
          eventTitles: [finding.title],
        });
      }
    }

    const receipt = change.finish();
    if (receipt.undoId !== null) {
      const record = sql(
        `INSERT INTO tracker_reply_changes
         (undo_id, job_id, status_before, status_after, outcome, automatic, source, assigned)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const update of updatesByJob.values()) {
        record.run(
          receipt.undoId,
          update.jobId,
          update.statusBefore,
          update.statusAfter,
          update.outcome,
          input.automatic ? 1 : 0,
          source,
          assignedJobIds.has(update.jobId) ? 1 : 0,
        );
      }
    }
    const changedIds = [...updatesByJob.keys()];
    if (changedIds.length > 0) {
      deps.invalidateEmployerFitsForJobs(changedIds);
      deps.changed(changedIds);
    }
    return {
      updatedApplications: updatesByJob.size,
      addedEvents: counts.added,
      updatedEvents: counts.updated,
      updates: [...updatesByJob.values()],
      ...receipt,
    };
  });
}
