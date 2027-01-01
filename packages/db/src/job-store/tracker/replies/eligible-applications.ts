import type {
  MailboxReceiptState,
  ReplyCheckReceipt,
  TrackerEvent,
  TrackerEventAtPrecision,
  TrackerReplySource,
  TrackerStatus,
  TrackerStatusSource,
} from "@nestor/contracts";
import { STANDING_SEND_OF_ROW } from "../../sends/ledger/send-identity";
import { ensureSendRecords } from "../../sends/records/send-records";
import type { JobStore } from "../../shared/store";
import { toIso } from "../../shared/to-iso";
import { employerMailAfterSend } from "../../status/application-row-sql";
import { parseTimestamp } from "./reply-times";
import {
  trackerStatusSource,
  type StoredTrackerRow,
  TRACKER_EVENT_COLUMNS,
  TRACKER_STATUS_PRECISION,
  type StoredEventRow,
  toStoredTrackerEvent,
} from "./stored-events";

/** @public Named in the store's own type. */
export interface ReplyCheckEligibleApplication {
  jobId: number;
  company: string;
  title: string;
  location: string;
  url: string;
  applyUrl: string | null;
  status: TrackerStatus;
  statusSource: TrackerStatusSource;
  appliedAt: string | null;
  statusAt: string;
  statusAtPrecision?: TrackerEventAtPrecision;
  manualStatusAt: string | null;
  archivedAt: string | null;
  events: TrackerEvent[];
  /**
   * Where the mailbox check stands on the receipt email for the send Nestor
   * recorded; null when Nestor recorded no confirmed send (a role added by hand).
   */
  mailboxReceipt: MailboxReceiptState | null;
  /** Identifies the exact send that was in scope when this read started. */
  sendInScope: { applicationId: number; sendNo: number } | null;
}

/**
 * A confirmed send's receipt-email state. A receipt the apply run itself
 * already saw in the mailbox (its receipt check investigations) or a later
 * reply from the employer counts as observed, so the scheduled check never
 * looks for it again.
 */
const MAILBOX_RECEIPT_STATE = `CASE
  WHEN a.state <> 'submitted' OR a.submitted_at IS NULL THEN NULL
  WHEN r.result = 'receipt_observed' OR ${employerMailAfterSend("e.id")} IS NOT NULL THEN 'receipt_observed'
  WHEN json_valid(a.submission_outcome_json) AND EXISTS (
    SELECT 1 FROM json_each(a.submission_outcome_json, '$.evidence') e,
      json_each(e.value, '$.receiptCheck.investigations') i
    WHERE json_extract(i.value, '$.channel') = 'mailbox'
      AND json_extract(i.value, '$.result') = 'receipt_observed'
  ) THEN 'receipt_observed'
  ELSE COALESCE(r.result, 'awaiting') END`;

/**
 * Sent tracked applications eligible for mailbox reply checking.
 * Strictly excludes `applying` and `not_sent` so Apply work and receipt checks stay untouched.
 */
export function eligibleApplicationsForReplyCheck(
  store: JobStore,
  jobIds?: readonly number[],
): ReplyCheckEligibleApplication[] {
  const { sql } = store;
  // A receipt is looked up for one send, so each sent application's send is
  // named first. One that cannot be named now is checked again next time.
  try {
    ensureSendRecords(store);
  } catch (error) {
    console.error("[send records] sent applications were not recorded", error);
  }
  const rows = sql(
    `SELECT t.job_id, j.company, j.title, j.location, j.url, j.apply_url,
            t.status, t.status_source, t.status_reply_source, t.applied_at, t.status_at,
            ${TRACKER_STATUS_PRECISION}, t.manual_status_at, t.archived_at,
            ${MAILBOX_RECEIPT_STATE} AS mailbox_receipt,
            a.id AS application_id, p.send_no
     FROM tracker t
     JOIN jobs j ON j.id = t.job_id
     LEFT JOIN applications a ON a.job_id = t.job_id
     LEFT JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
     LEFT JOIN application_mailbox_receipts r
       ON r.application_id = a.id AND r.send_no = p.send_no
     WHERE t.status NOT IN ('applying', 'not_sent')
       ${jobIds?.length ? "AND t.job_id IN (SELECT value FROM json_each(?))" : ""}
     ORDER BY (t.archived_at IS NOT NULL) ASC, COALESCE(t.applied_at, t.status_at) DESC, t.job_id DESC`,
  ).all(
    ...(jobIds?.length ? [JSON.stringify([...new Set(jobIds)])] : []),
  ) as (StoredTrackerRow & {
    location: string;
    url: string;
    apply_url: string | null;
    status_reply_source: TrackerReplySource | null;
    applied_at: number | null;
    status_at_precision: TrackerEventAtPrecision | null;
    mailbox_receipt: MailboxReceiptState | null;
    application_id: number | null;
    send_no: number | null;
  })[];

  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.job_id);
  const eventsByJob = new Map<number, TrackerEvent[]>();
  const eventRows = sql(
    `SELECT ${TRACKER_EVENT_COLUMNS} FROM tracker_events e
     WHERE job_id IN (SELECT value FROM json_each(?)) AND kind <> 'status'
     ORDER BY at DESC, id DESC`,
  ).all(JSON.stringify(ids)) as StoredEventRow[];
  for (const eventRow of eventRows) {
    const existing = eventsByJob.get(eventRow.job_id) ?? [];
    existing.push(toStoredTrackerEvent(eventRow));
    eventsByJob.set(eventRow.job_id, existing);
  }

  return rows.map((row) => ({
    jobId: row.job_id,
    company: row.company,
    title: row.title,
    location: row.location,
    url: row.url,
    applyUrl: row.apply_url,
    status: row.status,
    statusSource: trackerStatusSource(
      row.status_source,
      row.status_reply_source,
    ),
    appliedAt: row.applied_at === null ? null : toIso(row.applied_at),
    statusAt: toIso(row.status_at),
    ...(row.status_at_precision
      ? { statusAtPrecision: row.status_at_precision }
      : {}),
    manualStatusAt:
      row.manual_status_at === null ? null : toIso(row.manual_status_at),
    archivedAt: row.archived_at === null ? null : toIso(row.archived_at),
    events: eventsByJob.get(row.job_id) ?? [],
    mailboxReceipt: row.mailbox_receipt,
    sendInScope:
      row.mailbox_receipt && row.application_id !== null && row.send_no !== null
        ? { applicationId: row.application_id, sendNo: row.send_no }
        : null,
  }));
}

/**
 * Records what a mailbox check found for sent applications' receipt emails,
 * each for the send it was looked up for. One whose application has another
 * send by now (sent again, or a report taken back and made again while the
 * check ran) is dropped. A seen receipt is never downgraded by a later check
 * that did not see it. Returns how many receipts were newly seen.
 */
export function recordMailboxReceipts(
  store: JobStore,
  input: {
    receipts: readonly ReplyCheckReceipt[];
    applications: readonly Pick<
      ReplyCheckEligibleApplication,
      "jobId" | "sendInScope"
    >[];
    now: number;
  },
): number {
  if (input.receipts.length === 0) return 0;
  const sends = new Map(
    input.applications.map((item) => [item.jobId, item.sendInScope]),
  );
  let observed = 0;
  store.transaction(() => {
    for (const receipt of input.receipts) {
      const app = sends.get(receipt.jobId);
      if (!app) continue;
      const receivedAt = parseTimestamp(receipt.receivedAt);
      const changed = store
        .sql(
          `INSERT INTO application_mailbox_receipts
             (application_id, attempt, send_no, result, received_at, checked_at)
           SELECT a.id, a.attempt, p.send_no, ?, ?, ? FROM applications a
           JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
           WHERE a.id=? AND a.job_id=? AND a.submitted_at IS NOT NULL AND p.send_no=?
           ON CONFLICT (application_id) DO UPDATE SET
             attempt = excluded.attempt, send_no = excluded.send_no, result = excluded.result,
             received_at = excluded.received_at, checked_at = excluded.checked_at
           WHERE application_mailbox_receipts.send_no IS NOT excluded.send_no
             OR application_mailbox_receipts.result <> 'receipt_observed'`,
        )
        .run(
          receipt.result,
          receivedAt,
          input.now,
          app.applicationId,
          receipt.jobId,
          app.sendNo,
        );
      if (changed.changes && receipt.result === "receipt_observed")
        observed += 1;
    }
  });
  return observed;
}
