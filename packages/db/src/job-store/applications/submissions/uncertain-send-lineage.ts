import type {
  ApplicationRow,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";

/**
 * A send the app could not confirm waits for proof on its row: as Uncertain,
 * or as a step the model then handed to the person (Lever refused Nestor's
 * browser after an unconfirmed press, R13 AiFi). Either way the person's
 * check on the employer site settles it.
 */
export function settlesUncertainSend(
  row: ApplicationRow,
  receipt: SubmissionOutcomeRecord | null,
): boolean {
  return (
    row.submittedAt === null &&
    ((row.state === "uncertain" &&
      (!receipt || receipt.outcome === "outcome_uncertain")) ||
      // A hand-off, stopped, failed, or closed row still carrying an unconfirmed
      // send can still be settled by the person's check on the employer site.
      ((row.state === "needs_you" ||
        row.state === "blocked" ||
        row.state === "stopped" ||
        row.state === "failed" ||
        row.state === "skipped" ||
        row.state === "closed") &&
        receipt?.outcome === "outcome_uncertain"))
  );
}

export function isOwnSendLineage(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  outcome: Pick<
    SubmissionOutcomeRecord,
    "jobId" | "applicationRecordId" | "runId" | "resultId"
  >,
  resultId = `application_${row.id}_attempt_${row.attempt}`,
): boolean {
  return (
    outcome.jobId === String(row.jobId) &&
    outcome.applicationRecordId === `application_${row.id}` &&
    outcome.runId === `application_run_${row.id}` &&
    outcome.resultId === resultId
  );
}
