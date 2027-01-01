import {
  SaveApplicationLetterResultSchema,
  type ApplicationRow,
  type JobDetail,
  type SaveApplicationLetterResult,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";

import type { JobFinderDocumentManager } from "../../shared/workspace-service-contracts";
import { toResumeJob } from "../../resumes/write-resume";
import { applicationIdentity } from "../application-identity";

/**
 * The person corrects the letter of an application they have not sent.
 *
 * Their words become the job's approved letter, the same one every later fill
 * or send reads back (`getApprovedApplicationLetter` -> `approvedLetterText`)
 * and puts on the form in place of the letter the run wrote. Saving it asks
 * for no approval and changes nothing on the employer's site by itself; the
 * review card keeps what the last run actually recorded on the form.
 */
export async function saveApplicationLetterEdit(input: {
  row: ApplicationRow | null;
  job: JobDetail | null;
  receipt: SubmissionOutcomeRecord | null;
  text: string;
  save: JobFinderDocumentManager["saveApprovedApplicationLetter"];
}): Promise<SaveApplicationLetterResult> {
  const result = (reason?: string) =>
    SaveApplicationLetterResultSchema.parse(
      reason ? { saved: false, reason } : { saved: true },
    );
  const { row, job } = input;
  if (!row || !job) return result("This application is no longer saved.");
  if (
    row.state === "submitted" ||
    row.submittedAt !== null ||
    input.receipt?.outcome === "submitted"
  )
    return result(
      "This application was already sent, so its letter can no longer change.",
    );
  // A run that is filling or sending already read the letter it uses.
  if (row.state === "running" || row.state === "submitting")
    return result(
      "Apply is working on this application right now. Edit the letter once it stops.",
    );
  if (!input.save) return result("Letters cannot be saved on this computer.");
  const text = input.text.trim();
  if (!text) return result("The letter cannot be empty.");
  const savedJob = toResumeJob(job);
  try {
    await input.save({
      job: savedJob,
      applicationRecord: {
        id: applicationIdentity(row.id, row.attempt).applicationRecordId,
        jobId: savedJob.id,
      },
      text,
    });
  } catch (error) {
    // The document library words its own refusals for the person.
    return result(
      error instanceof Error &&
        error.name === "ApplicationDocumentLibraryError" &&
        error.message
        ? error.message
        : "The letter wasn’t saved. Try again.",
    );
  }
  return result();
}
