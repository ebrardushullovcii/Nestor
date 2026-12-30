import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { accessKind } from "./application-access-kind";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import type { ApplicationStepResult } from "./application-step-runner";
import { followConfirmedApplicationLedger } from "./application-ledger-confirmed";
import { followRefusedApplicationLedger } from "./application-ledger-refused";
import type { readApplicationAdmission } from "./application-admission";
import type { executeApplicationForm } from "./application-form-execution";
import type { readApplicationFinalResult } from "./application-final-result";
import type { readEffectiveApplicationResult } from "./application-effective-results";
import type { saveFinalApplicationWork } from "./application-final-storage";
import type { createFormProgress } from "./application-attempt-state";

type FinishApplicationFromLedgerInput = {
  result: NonNullable<
    ApplicationStepResult<ReturnType<typeof executeApplicationForm>>
  >["result"];
  formProgress: ReturnType<typeof createFormProgress>;
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  effectiveSubmitted: NonNullable<
    ApplicationStepResult<ReturnType<typeof readEffectiveApplicationResult>>
  >["effectiveSubmitted"];
  applications: ApplicationStore;
  row: ApplicationRow;
  employerWeeklyLimit: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["employerWeeklyLimit"];
  job: JobDetail;
  closeAllPages: (id: number, maxAttempt: number) => Promise<void>;
  effectiveUnsettledNonWaiting: NonNullable<
    ApplicationStepResult<ReturnType<typeof readEffectiveApplicationResult>>
  >["effectiveUnsettledNonWaiting"];
  planLateReceiptCheck: (row: ApplicationRow) => void;
  recordedSend: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["recordedSend"];
  current: (row: ApplicationRow) => boolean;
  closePage: (id: number, attempt: number) => Promise<void>;
  recordedSiteQuotaCooldown: NonNullable<
    ReturnType<typeof saveFinalApplicationWork>
  >["recordedSiteQuotaCooldown"];
  parkRejectedRequest: (row: ApplicationRow) => void;
};

export function* finishApplicationFromLedger(
  state: FinishApplicationFromLedgerInput,
) {
  const {
    result,
    sanitizedResult,
    effectiveSubmitted,
    applications,
    row,
    employerWeeklyLimit,
    job,
    closeAllPages,
    effectiveUnsettledNonWaiting,
    planLateReceiptCheck,
    recordedSend,
    current,
    closePage,
    recordedSiteQuotaCooldown,
    parkRejectedRequest,
  } = state;

  const handedToPerson =
    result.questions.some(
      (question) => question.status === "detected" && !question.submittedAnswer,
    ) ||
    (state.formProgress.agent?.pauses ?? []).some(
      (pause) => accessKind(pause.blocker) !== null,
    );
  const sendFailureReason =
    sanitizedResult.detail?.trim() || sanitizedResult.summary?.trim() || null;
  if (
    !(yield* followConfirmedApplicationLedger({
      effectiveSubmitted,
      applications,
      row,
      sendFailureReason,
      employerWeeklyLimit,
      job,
      closeAllPages,
      effectiveUnsettledNonWaiting,
      planLateReceiptCheck,
    }))
  )
    return;
  if (
    !(yield* followRefusedApplicationLedger({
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
    }))
  )
    return;
  if (result.requestRejected) {
    parkRejectedRequest(row);
    return;
  }
  return true;
}
