import { applicationIdentity } from "../application-identity";
import {
  isWaitingSendOutcome,
  selectPreferredSendOutcome,
} from "../receipts/uncertain-send-settlement";
import {
  SubmissionOutcomeRecordSchema,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { SendGuards } from "@nestor/db/job-store";
import { currentSendOutcomes } from "../../applying/sending/current-send-outcomes";

type SendLedger = Pick<SendGuards, "getSubmissionIdempotencyRecord"> & {
  listSubmissionOutcomeRecords(options?: {
    jobId?: string;
  }): Promise<readonly { id?: string; idempotencyKey?: string }[]>;
};

function compareSendResolutions(
  a: SubmissionOutcomeRecord,
  b: SubmissionOutcomeRecord,
): number {
  const resolvedFirst =
    Number(a.outcome === "outcome_uncertain") -
    Number(b.outcome === "outcome_uncertain");
  if (resolvedFirst || a.verifiedAt === b.verifiedAt) return resolvedFirst;
  if (!a.verifiedAt) return 1;
  if (!b.verifiedAt) return -1;
  return Date.parse(b.verifiedAt) - Date.parse(a.verifiedAt);
}

export function compareSendAttempts(
  a: SubmissionOutcomeRecord,
  b: SubmissionOutcomeRecord,
): number {
  return (
    Number(b.outcome === "submitted") - Number(a.outcome === "submitted") ||
    Date.parse(b.attemptedAt) - Date.parse(a.attemptedAt) ||
    compareSendResolutions(a, b)
  );
}

function matchesApplicationAttemptLineage(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  outcome: Pick<
    SubmissionOutcomeRecord,
    "jobId" | "applicationRecordId" | "runId" | "resultId"
  >,
): boolean {
  const identity = applicationIdentity(row.id, row.attempt);
  if (
    outcome.jobId !== String(row.jobId) ||
    outcome.applicationRecordId !== identity.applicationRecordId ||
    outcome.runId !== identity.runId
  ) {
    return false;
  }
  const match = /^application_(\d+)_attempt_(\d+)$/u.exec(outcome.resultId);
  if (!match) return false;
  const attempt = Number(match[2]);
  return (
    Number(match[1]) === row.id &&
    Number.isSafeInteger(attempt) &&
    attempt >= 0 &&
    attempt <= row.attempt
  );
}

/**
 * This application's highest-precedence active send as the send ledger holds
 * it now (from this attempt or any prior attempt): a confirmed send, or else
 * the latest unsettled uncertain one. Null when no active send is recorded.
 */
export async function recordedSend(
  ledger: SendLedger,
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  currentAttemptOnly = false,
): Promise<SubmissionOutcomeRecord | null> {
  const sends = (
    await currentSendOutcomes(
      ledger,
      await ledger.listSubmissionOutcomeRecords({ jobId: String(row.jobId) }),
    )
  )
    .map((outcome) => SubmissionOutcomeRecordSchema.parse(outcome))
    .filter(
      (outcome) =>
        matchesApplicationAttemptLineage(row, outcome) &&
        (!currentAttemptOnly ||
          outcome.resultId ===
            applicationIdentity(row.id, row.attempt).resultId) &&
        ["submitted", "outcome_uncertain"].includes(outcome.outcome),
    )
    .sort(compareSendAttempts);
  return selectPreferredSendOutcome(sends);
}

/**
 * Reconcile startup rows with the send ledger before preparation recovery runs.
 * Any failed, running, or queued row with an active confirmed or unsettled
 * uncertain send (from this attempt or any prior attempt, including armed sends
 * converted by recoverArmedSubmissionAttempts) settles truthfully to submitted
 * or uncertain so it is never automatically re-queued into a fresh Apply/Send
 * attempt (ADR 0079 Mechanic #4). A handoff (including blocked) stays
 * open unless this exact attempt has a confirmed receipt.
 */
export async function followRecordedSends(
  applications: Pick<ApplicationStore, "listWorkInState" | "followSendLedger"> &
    Partial<Pick<ApplicationStore, "scheduleReceiptCheck">>,
  ledger: SendLedger,
  options?: {
    scheduleInterruptedRunningChecks?: boolean;
    transaction?: <T>(write: () => T) => T;
  },
): Promise<number[]> {
  const runInTx = options?.transaction ?? (<T>(write: () => T) => write());
  const healed: number[] = [];
  for (const state of [
    "failed",
    "running",
    "queued",
    "stopped",
    "needs_you",
  ] as const) {
    // The send may belong to any row, including one outside the default page.
    for (const row of applications.listWorkInState(state, -1)) {
      if (!row.attempt) continue;
      const sent = await recordedSend(ledger, row, state === "needs_you");
      if (
        sent &&
        (sent.outcome === "submitted" ||
          (state !== "stopped" && state !== "needs_you"))
      ) {
        const followed = runInTx(() => {
          if (!applications.followSendLedger(row.id, row.attempt, sent))
            return false;
          if (
            options?.scheduleInterruptedRunningChecks &&
            state === "running" &&
            sent.outcome === "outcome_uncertain" &&
            !isWaitingSendOutcome(sent) &&
            sent.resultId === applicationIdentity(row.id, row.attempt).resultId
          ) {
            applications.scheduleReceiptCheck?.(row.id, row.attempt);
          }
          return true;
        });
        if (followed) healed.push(row.id);
      }
    }
  }
  return healed;
}
