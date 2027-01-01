import type {
  ApplicationRow,
  JobDetail,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { formatEmployerPacingPauseReason } from "../queue/pacing-and-quota";
import type { checkApplicationEmployerPacing } from "../queue/application-admission-pacing";

type FollowConfirmedApplicationLedgerInput = {
  effectiveSubmitted: SubmissionOutcomeRecord | null;
  applications: ApplicationStore;
  row: ApplicationRow;
  sendFailureReason: string | null;
  employerWeeklyLimit: NonNullable<
    ReturnType<typeof checkApplicationEmployerPacing>
  >["employerWeeklyLimit"];
  job: JobDetail;
  closeAllPages: (id: number, maxAttempt: number) => Promise<void>;
  effectiveUnsettledNonWaiting: SubmissionOutcomeRecord | null;
  planLateReceiptCheck: (row: ApplicationRow) => void;
};

export async function followConfirmedApplicationLedger(
  state: FollowConfirmedApplicationLedgerInput,
) {
  const {
    effectiveSubmitted,
    applications,
    row,
    sendFailureReason,
    employerWeeklyLimit,
    job,
    closeAllPages,
    effectiveUnsettledNonWaiting,
    planLateReceiptCheck,
  } = state;

  if (effectiveSubmitted) {
    applications.beginSubmission(row.id, row.attempt);
    applications.recordSubmission(
      row.id,
      row.attempt,
      effectiveSubmitted,
      sendFailureReason,
    );
    if (employerWeeklyLimit !== null) {
      const afterSubmitPacing = applications.countEmployerApplicationsInWindow(
        job.company,
        undefined,
        { excludeApplicationId: row.id },
      );
      if (afterSubmitPacing.submittedCount >= employerWeeklyLimit) {
        applications.pauseQueuedForEmployerPacing(
          job.company,
          formatEmployerPacingPauseReason(job.company, employerWeeklyLimit),
          { excludeApplicationId: row.id },
        );
      }
    }
    await closeAllPages(row.id, row.attempt);
    return;
  }
  if (effectiveUnsettledNonWaiting) {
    applications.beginSubmission(row.id, row.attempt);
    applications.recordSubmission(
      row.id,
      row.attempt,
      effectiveUnsettledNonWaiting,
      sendFailureReason,
    );
    planLateReceiptCheck(row);
    await closeAllPages(row.id, row.attempt);
    return;
  }
  return true;
}
