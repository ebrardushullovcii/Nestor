import type { ApplicationRow, ApplicationApplyMode } from "@nestor/contracts";
import { APPLICATION_AWAITS_APPROVAL } from "../../status/shortlist-status";
import { applicationStatusFrom } from "../../status/status";
import { toIso } from "../../shared/to-iso";
import {
  RECEIPT_CHECK_AT,
  RECEIPT_CHECK_PENDING,
} from "../../status/application-row-sql";

export type Row = {
  id: number;
  job_id: number;
  mode: ApplicationApplyMode;
  title: string;
  company: string;
  location: string;
  state: ApplicationRow["state"];
  resume_approval_required: number;
  receipt_check_pending: number;
  receipt_check_at: number | null;
  receipt_check_interruption: "stopped" | "failed" | null;
  attempt: number;
  queued_at: number;
  updated_at: number;
  submitted_at: number | null;
  error: string | null;
};

export const COLUMNS = `a.id, a.job_id, a.mode, j.title, j.company, j.location, CASE WHEN a.posting_closed=1 THEN 'closed' ELSE COALESCE(a.disposition,a.state) END AS state,
  a.attempt, a.queued_at, a.updated_at, a.submitted_at, a.error,
  ${RECEIPT_CHECK_PENDING} AS receipt_check_pending,
  ${RECEIPT_CHECK_AT} AS receipt_check_at,
  CASE WHEN a.state = 'uncertain' THEN (SELECT interruption FROM application_receipt_checks
    WHERE application_id=a.id AND attempt=a.attempt) END AS receipt_check_interruption,
  ${APPLICATION_AWAITS_APPROVAL} AS resume_approval_required`;

/**
 * Queueing a job always makes its tracker row. An application without one is
 * in no list, and nothing continues it.
 */
export const NO_TRACKER_ROW_STATUS = applicationStatusFrom("stopped", false);

export function toStoredRow(
  row: Row,
  status: ApplicationRow["status"],
): ApplicationRow {
  return {
    id: row.id,
    jobId: row.job_id,
    mode: row.mode,
    title: row.title,
    company: row.company,
    location: row.location,
    state: row.state,
    status,
    ...(row.receipt_check_pending ? { receiptCheckPending: true } : {}),
    ...(row.receipt_check_pending && row.receipt_check_at !== null
      ? { receiptCheckAt: toIso(row.receipt_check_at) }
      : {}),
    ...(row.receipt_check_interruption
      ? { receiptCheckInterruption: row.receipt_check_interruption }
      : {}),
    ...(row.resume_approval_required ? { resumeApprovalRequired: true } : {}),
    attempt: row.attempt,
    queuedAt: toIso(row.queued_at),
    updatedAt: toIso(row.updated_at),
    submittedAt: row.submitted_at === null ? null : toIso(row.submitted_at),
    error: row.error,
  };
}
