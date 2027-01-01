import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { createReplyScheduleStore, type JobStore } from "@nestor/db/job-store";

export function createLateReceiptCheck({
  jobs,
  applications,
}: {
  jobs: JobStore;
  applications: ApplicationStore;
}) {
  /**
   * With mailbox checks on, a send this run left uncertain and that has no
   * check planned gets the existing verification-only receipt check. The
   * scheduled mailbox check reads mail only for confirmed sends. The check
   * waits a little because receipts can arrive late: Wellfound's comes 10–15
   * minutes after the send while its upsell is open. The send is never replayed.
   */
  const planLateReceiptCheck = (row: ApplicationRow): void => {
    if (!createReplyScheduleStore(jobs, "mailbox").read().enabled) return;
    const latest = applications.getApplication(row.id);
    if (
      latest?.attempt !== row.attempt ||
      latest.state !== "uncertain" ||
      latest.receiptCheckPending ||
      latest.receiptCheckInterruption
    )
      return;
    applications.scheduleReceiptCheck(row.id, row.attempt, {
      checkAt: Date.now() + LATE_RECEIPT_CHECK_DELAY_MS,
    });
  };

  /** How long after an uncertain send its mailbox-enabled receipt check runs. */
  const LATE_RECEIPT_CHECK_DELAY_MS = 20 * 60_000;
  return { planLateReceiptCheck };
}
