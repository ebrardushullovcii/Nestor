import { isWaitingSendOutcome } from "./uncertain-send-settlement";
import type {
  ApplicationRow,
  ApplyExecutionResult,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { formatSiteQuotaPauseReason } from "./pacing-and-quota";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import { waitFor } from "./application-step-runner";

type FollowRefusedApplicationLedgerInput = {
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  result: ApplyExecutionResult;
  recordedSend: SubmissionOutcomeRecord | null;
  handedToPerson: boolean;
  applications: ApplicationStore;
  row: ApplicationRow;
  current: (row: ApplicationRow) => boolean;
  closePage: (id: number, attempt: number) => Promise<void>;
  recordedSiteQuotaCooldown: null;
  sendFailureReason: string | null;
  planLateReceiptCheck: (row: ApplicationRow) => void;
};

export function* followRefusedApplicationLedger(
  state: FollowRefusedApplicationLedgerInput,
) {
  const {
    sanitizedResult,
    result,
    recordedSend,
    handedToPerson,
    applications,
    row,
    current,
    closePage,
    recordedSiteQuotaCooldown,
    sendFailureReason,
    planLateReceiptCheck,
  } = state;

  // The model's own finish after a send the ledger recorded as not sent:
  // the site showed an earlier application, or the posting closed. The
  // not-sent record stays on the row and in the ledger; the row says what
  // the model decided rather than a generic failure.
  function readModelSkipReason() {
    return (
      sanitizedResult.alreadyApplied?.evidence ??
      sanitizedResult.skipReason ??
      null
    );
  }
  const modelSkipReason = readModelSkipReason();
  const modelClosedPosting = result.blocker?.code === "application_closed";
  if (recordedSend && handedToPerson)
    applications.recordUnsettledSend(row.id, row.attempt, recordedSend);
  else if (
    recordedSend?.outcome === "not_submitted" &&
    (modelSkipReason || modelClosedPosting)
  ) {
    applications.retainNotSubmittedSend(row.id, row.attempt, recordedSend);
    if (modelSkipReason) {
      if (
        !applications.skip(row.id, row.attempt, modelSkipReason) &&
        current(row)
      )
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error: modelSkipReason,
        });
    } else {
      function readClosedPostingReason() {
        return (
          sanitizedResult.detail?.trim() ||
          sanitizedResult.summary?.trim() ||
          sanitizedResult.blocker?.summary?.trim()
        );
      }
      const closedReason = readClosedPostingReason();
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "closed",
        ...(closedReason ? { error: closedReason } : {}),
      });
    }
    yield* waitFor(closePage(row.id, row.attempt));
    return;
  } else if (recordedSend && !isWaitingSendOutcome(recordedSend)) {
    applications.beginSubmission(row.id, row.attempt);
    if (recordedSiteQuotaCooldown && recordedSend.outcome === "not_submitted") {
      applications.recordSubmission(
        row.id,
        row.attempt,
        recordedSend,
        formatSiteQuotaPauseReason(recordedSiteQuotaCooldown),
        { stopOnNotSubmitted: true },
      );
      yield* waitFor(closePage(row.id, row.attempt));
    } else {
      applications.recordSubmission(
        row.id,
        row.attempt,
        recordedSend,
        sendFailureReason,
      );
      if (recordedSend.outcome === "outcome_uncertain")
        planLateReceiptCheck(row);
    }
    return;
  }
  return true;
}
