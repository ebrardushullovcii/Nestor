import { type ApplicationRow } from "@nestor/contracts";
import { type Row, COLUMNS } from "../history/application-rows";
import type { ApplicationContext } from "../preparation/application-context";
export function receiptChecks(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "deliveryChanged" | "toRows" | "getApplication"
  >,
) {
  const { store, sql, deliveryChanged, toRows, getApplication } = context;
  return {
    /** Remember an interrupted or scheduled-release send, including across a quit before it settles. */
    scheduleReceiptCheck(
      id: number,
      attempt: number,
      options?: { checkAt?: number | null; reschedule?: boolean },
    ): boolean {
      const hasCheckAt =
        options?.checkAt !== undefined && options.checkAt !== null;
      const checkAt =
        hasCheckAt && Number.isFinite(options.checkAt)
          ? Math.trunc(options.checkAt!)
          : null;
      // A reopened send can belong to an earlier attempt of this same
      // application. Reconstruct its canonical identity before matching.
      const resultId = "json_extract(submission_outcome_json,'$.resultId')";
      const prefix = "('application_' || id || '_attempt_')";
      const sendAttempt = `CAST(substr(${resultId}, length(${prefix}) + 1) AS INTEGER)`;
      const eligible = `SELECT id, attempt FROM applications WHERE id=? AND attempt=?
        AND state IN ('running','submitting','uncertain') AND submitted_at IS NULL
        AND posting_closed=0 AND disposition IS NULL
        AND (state='running' OR submission_outcome_json IS NULL OR
          (json_extract(submission_outcome_json,'$.outcome') = 'outcome_uncertain'
            AND json_extract(submission_outcome_json,'$.applicationRecordId') = 'application_' || id
            AND ${sendAttempt} BETWEEN 1 AND attempt
            AND ${resultId} = ${prefix} || ${sendAttempt}
            AND json_extract(submission_outcome_json,'$.browserAction.reason') IS NOT 'awaiting_email_verification'))`;
      return store.transaction(() => {
        const inserted = sql(
          `INSERT OR IGNORE INTO application_receipt_checks (application_id, attempt, check_at)
           SELECT id, attempt, ? FROM (${eligible})`,
        ).run(checkAt, id, attempt);
        let updated = false;
        if (!inserted.changes && checkAt !== null) {
          const exists = sql(eligible).get(id, attempt);
          if (exists) {
            const update = options?.reschedule
              ? sql(
                  `UPDATE application_receipt_checks
                   SET check_at=?, interruption=NULL
                   WHERE application_id=? AND attempt=?
                     AND (interruption IS NOT NULL OR check_at IS NOT ?)`,
                ).run(checkAt, id, attempt, checkAt)
              : sql(
                  `UPDATE application_receipt_checks
                   SET check_at=?
                   WHERE application_id=? AND attempt=? AND interruption IS NULL
                     AND check_at IS NOT ?`,
                ).run(checkAt, id, attempt, checkAt);
            updated = Boolean(update.changes);
          }
        }
        if (inserted.changes || updated)
          deliveryChanged(getApplication(id)!.jobId);
        return Boolean(inserted.changes || updated);
      });
    },

    hasPendingReceiptCheck(): boolean {
      // An idle queue should never scan the person's past unconfirmed sends.
      return !!sql(`SELECT 1 FROM application_receipt_checks c
        CROSS JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
        WHERE c.interruption IS NULL AND a.state='uncertain' LIMIT 1`).get();
    },

    hasDueReceiptCheck(now = Date.now()): boolean {
      return !!sql(`SELECT 1 FROM application_receipt_checks c
        CROSS JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
        WHERE c.interruption IS NULL AND a.state='uncertain'
          AND (c.check_at IS NULL OR c.check_at <= ?) LIMIT 1`).get(now);
    },

    nextPendingReceiptCheckAt(now = Date.now()): number | null {
      const row =
        sql(`SELECT MIN(c.check_at) AS next_at FROM application_receipt_checks c
        CROSS JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
        WHERE c.interruption IS NULL AND a.state='uncertain'
          AND c.check_at IS NOT NULL AND c.check_at > ?`).get(now) as
          | { next_at: number | null }
          | undefined;
      return row?.next_at ?? null;
    },

    pendingReceiptChecks(options?: { dueAt?: number }): ApplicationRow[] {
      const rows =
        options?.dueAt !== undefined
          ? (sql(`SELECT ${COLUMNS} FROM application_receipt_checks c
              JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
              JOIN jobs j ON j.id=a.job_id
              WHERE c.interruption IS NULL AND a.state='uncertain'
                AND (c.check_at IS NULL OR c.check_at <= ?)
              ORDER BY COALESCE(c.check_at, 0), a.updated_at, a.id`).all(
              options.dueAt,
            ) as Row[])
          : (sql(`SELECT ${COLUMNS} FROM application_receipt_checks c
              JOIN applications a ON a.id=c.application_id AND a.attempt=c.attempt
              JOIN jobs j ON j.id=a.job_id WHERE c.interruption IS NULL AND a.state='uncertain'
              ORDER BY COALESCE(c.check_at, 0), a.updated_at, a.id`).all() as Row[]);
      return toRows(rows);
    },

    finishReceiptCheck(
      id: number,
      attempt: number,
      interruption?: "stopped" | "failed",
    ): boolean {
      return store.transaction(() => {
        const update = interruption
          ? sql(`UPDATE application_receipt_checks SET interruption=?
              WHERE application_id=? AND attempt=? AND interruption IS NULL`).run(
              interruption,
              id,
              attempt,
            )
          : sql(`DELETE FROM application_receipt_checks
              WHERE application_id=? AND attempt=?`).run(id, attempt);
        if (update.changes) deliveryChanged(getApplication(id)!.jobId);
        return Boolean(update.changes);
      });
    },
  };
}
