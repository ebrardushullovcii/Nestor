import {
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import {
  applicationSendReviews,
  REVIEWABLE_APPLICATION,
  isOwnApplicationAttemptLineage,
} from "../../sends/records/application-send-review";
import { STANDING_SEND_OF_ROW } from "../../sends/ledger/send-identity";
import { toIso } from "../../shared/to-iso";
import { employerMailAfterSend } from "../../status/application-row-sql";
import type { ApplicationContext } from "../preparation/application-context";
import { effectiveLedgerOutcomes } from "../../sends/ledger/effective-ledger-outcomes";
import { EVENT_PRECISION } from "../../tracker/replies/stored-events";
export function applicationReceipts(
  context: Pick<ApplicationContext, "sql" | "getApplication">,
) {
  const { sql, getApplication } = context;
  return {
    getSendReview(id: number) {
      return applicationSendReviews(sql).get(id);
    },

    /**
     * Every ledger record for this application's sends, oldest first,
     * including records a later revision of the same call superseded (a
     * confirmation reopened for checking, then settled). Read-only history:
     * the effective outcome per call stays `getSendReview`'s.
     */
    getSendHistory(id: number): SubmissionOutcomeRecord[] {
      const row = getApplication(id);
      if (!row) return [];
      return (
        sql(
          `SELECT value FROM send_outcomes WHERE job_id = ? AND json_valid(value) ORDER BY rowid`,
        ).all(String(row.jobId)) as { value: string }[]
      ).flatMap(({ value }) => {
        const parsed = SubmissionOutcomeRecordSchema.safeParse(
          JSON.parse(value),
        );
        return parsed.success &&
          isOwnApplicationAttemptLineage(row, parsed.data)
          ? [parsed.data]
          : [];
      });
    },

    /**
     * Ids of the `getSendHistory` records the ledger holds in effect now: one
     * per send call (the `send_keys` pointer, or the latest record of a call
     * without a key). Every other record of that call was replaced by a later
     * revision of the same send and is history, not another send.
     */
    getSendHistoryInEffect(id: number): string[] {
      const row = getApplication(id);
      if (!row) return [];
      return effectiveLedgerOutcomes(sql, row.jobId).flatMap((entry) => {
        const parsed = SubmissionOutcomeRecordSchema.safeParse(
          JSON.parse(entry.value),
        );
        return parsed.success &&
          isOwnApplicationAttemptLineage(row, parsed.data)
          ? [parsed.data.id]
          : [];
      });
    },

    getMailboxReceipt(id: number) {
      const row = sql(`SELECT r.result, r.received_at, r.checked_at,
            ${employerMailAfterSend("e.at")} AS employer_mail_at,
            ${employerMailAfterSend(EVENT_PRECISION)} AS employer_mail_precision
          FROM applications a
          LEFT JOIN application_standing_sends p ON ${STANDING_SEND_OF_ROW}
          LEFT JOIN application_mailbox_receipts r
            ON r.application_id = a.id AND r.send_no = p.send_no
          WHERE a.id = ? AND a.state = 'submitted' AND a.submitted_at IS NOT NULL`).get(
        id,
      ) as
        | {
            result: "receipt_observed" | "no_receipt_observed" | null;
            received_at: number | null;
            checked_at: number | null;
            employer_mail_at: number | null;
            employer_mail_precision: "day" | "unknown" | null;
          }
        | undefined;
      if (!row) return undefined;
      if (row.result !== "receipt_observed" && row.employer_mail_at !== null)
        return {
          result: "receipt_observed" as const,
          // Only a full time is shown as one.
          receivedAt:
            row.employer_mail_precision === null
              ? toIso(row.employer_mail_at)
              : null,
          checkedAt: toIso(row.checked_at ?? row.employer_mail_at),
        };
      return row.result && row.checked_at !== null
        ? {
            result: row.result,
            receivedAt:
              row.received_at === null ? null : toIso(row.received_at),
            checkedAt: toIso(row.checked_at),
          }
        : undefined;
    },

    getSubmissionReceipt(id: number): SubmissionOutcomeRecord | null {
      const row = sql(
        `SELECT submission_outcome_json, (${REVIEWABLE_APPLICATION}) AS reviewable
         FROM applications WHERE id = ?`,
      ).get(id) as
        | { submission_outcome_json: string | null; reviewable: number }
        | undefined;
      if (row?.reviewable) {
        const projected = applicationSendReviews(sql).get(id);
        if (projected?.receipt) return projected.receipt;
      }
      return row?.submission_outcome_json
        ? SubmissionOutcomeRecordSchema.parse(
            JSON.parse(row.submission_outcome_json),
          )
        : null;
    },
  };
}
