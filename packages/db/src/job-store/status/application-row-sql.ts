export const STOPPED_WITHOUT_RECORDED_REASON =
  "Stopped before submitting (reason not recorded in earlier build).";

/**
 * A column of the employer's first mail about the send on row `a`, or NULL
 * without one. Their reply shows the application arrived even when no separate
 * receipt was seen. Mail dated by day only is stored at midday, so half a day
 * around it is that same day; a mailbox that shows only minutes can date an
 * instant reply just before the send.
 */
export const employerMailAfterSend = (column: string) => `(
  SELECT ${column} FROM tracker_events e
  WHERE e.job_id = a.job_id AND e.kind <> 'status' AND e.source = 'mailbox'
    AND COALESCE(e.reply_source, 'mailbox') = 'mailbox'
    AND e.at >= a.submitted_at
      - CASE WHEN e.at_precision = 'day' THEN 43200000 ELSE 60000 END
  ORDER BY e.at, e.id LIMIT 1)`;

/** The send remains uncertain in the ledger until its receipt is resolved. */
export const RECEIPT_CHECK_PENDING = `(a.state = 'uncertain' AND a.id IN (
  SELECT application_id FROM application_receipt_checks WHERE interruption IS NULL
))`;

/** Scheduled epoch ms when a delayed pending receipt check becomes due, if any. */
export const RECEIPT_CHECK_AT = `CASE WHEN ${RECEIPT_CHECK_PENDING} THEN (
  SELECT check_at FROM application_receipt_checks
  WHERE application_id = a.id AND attempt = a.attempt AND interruption IS NULL
) END`;
