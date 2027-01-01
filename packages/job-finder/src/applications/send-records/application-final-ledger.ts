import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { accessKind } from "../run/application-access-kind";
import type { sanitizeApplicationResult } from "../results/application-result-evidence";
import { followConfirmedApplicationLedger } from "./application-ledger-confirmed";
import { followRefusedApplicationLedger } from "./application-ledger-refused";
import type { readApplicationAdmission } from "../admission/application-admission";
import type { executeApplicationForm } from "../run/application-form-execution";
import type { readApplicationFinalResult } from "../results/application-final-result";
import type { readEffectiveApplicationResult } from "../results/application-effective-results";
import type { saveFinalApplicationWork } from "../results/application-final-storage";
import type { createFormProgress } from "../attempts/application-attempt-state";

type FinishApplicationFromLedgerInput = {
  result: NonNullable<
    Awaited<ReturnType<typeof executeApplicationForm>>
  >["result"];
  formProgress: ReturnType<typeof createFormProgress>;
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  effectiveSubmitted: NonNullable<
    Awaited<ReturnType<typeof readEffectiveApplicationResult>>
  >["effectiveSubmitted"];
  applications: ApplicationStore;
  row: ApplicationRow;
  employerWeeklyLimit: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["employerWeeklyLimit"];
  job: JobDetail;
  closeAllPages: (id: number, maxAttempt: number) => Promise<void>;
  effectiveUnsettledNonWaiting: NonNullable<
    Awaited<ReturnType<typeof readEffectiveApplicationResult>>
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

export async function finishApplicationFromLedger(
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
    !(await followConfirmedApplicationLedger({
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
    !(await followRefusedApplicationLedger({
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
