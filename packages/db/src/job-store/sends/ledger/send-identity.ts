import type { JobStore } from "../../shared/store";

/**
 * Which of its sends a sent application has now.
 *
 * Every send of an application has its own number (`application_sends`), and
 * `application_standing_sends p` names the one the application has now,
 * beside the facts of `applications a` it was read from. This condition says
 * `p` still holds: the row is as it was read. A row that changed since (sent
 * again, reported again, confirmed again) has no standing send until
 * `ensureSendRecords` reads it anew, so what is kept about one send (its
 * record, what the mailbox check found for it) never passes to another send
 * of the same application.
 */
export const STANDING_SEND_OF_ROW = `p.application_id = a.id
  AND p.attempt = a.attempt AND p.sent_at = a.submitted_at
  AND p.outcome_id IS a.submission_outcome_id
  AND a.state = 'submitted'`;

/**
 * Ties each mailbox result that names no send yet to the send its
 * application has, where the result is for the attempt that sent it: what
 * the checks recorded before results named their send. One for an attempt
 * the application has no send from is kept and tied to none (send 0). One
 * whose send has no record yet waits for it.
 */
export function bindMailboxReceiptsToSends(store: JobStore): void {
  store
    .sql(
      `UPDATE application_mailbox_receipts SET send_no = CASE
        WHEN EXISTS (
          SELECT 1 FROM applications a
          WHERE a.id = application_mailbox_receipts.application_id
            AND a.attempt = application_mailbox_receipts.attempt
            AND a.state = 'submitted' AND a.submitted_at IS NOT NULL
        ) THEN (
          SELECT p.send_no FROM applications a
          JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
          WHERE a.id = application_mailbox_receipts.application_id
        )
        ELSE 0 END
      WHERE send_no IS NULL`,
    )
    .run();
}
