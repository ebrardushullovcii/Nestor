import {
  DraftJobCoverLetterInputSchema,
  DraftJobCoverLetterResultSchema,
  GetJobCoverLetterInputSchema,
  JobCoverLetterStateSchema,
  SaveJobCoverLetterInputSchema,
  SaveJobCoverLetterResultSchema,
  type ApplicationDetails,
  type ApplicationDocumentRevision,
  type DraftJobCoverLetterResult,
  type JobCoverLetterState,
  type SaveJobCoverLetterResult,
} from "@nestor/contracts";

import { getJobStore } from "../services/job-store";

/**
 * The letter the person saved for an unsent application, when it is not
 * already the letter the last run put on the form.
 *
 * `approved` is the same lookup the next fill or send reads as
 * `approvedLetterText`, so what this shows is what goes out next. A sent
 * application shows only what was sent.
 */
export function pendingLetterEdit(
  details: Pick<ApplicationDetails, "application" | "reviewCard" | "receipt">,
  approved: ApplicationDocumentRevision | null,
): ApplicationDetails["letterEdit"] {
  if (!approved?.approvedAt || approved.kind !== "cover_letter") return undefined;
  const { application, receipt } = details;
  if (
    application.state === "submitted" ||
    application.submittedAt !== null ||
    receipt?.outcome === "submitted"
  )
    return undefined;
  const text = approved.content.trim();
  if (!text || details.reviewCard?.letter?.text.trim() === text)
    return undefined;
  return { text: approved.content, savedAt: approved.approvedAt };
}

const JOB_GONE = "This job is no longer saved.";

async function loadDocuments() {
  const [{ getApplicationDocumentLibrary }, { jobCoverLetterJob }] =
    await Promise.all([
      import("../services/job-finder/documents/application-document-library-instance"),
      import("../services/job-finder/documents/application-document-library"),
    ]);
  return { library: getApplicationDocumentLibrary(), jobCoverLetterJob };
}

/** The document library words its own refusals for the person. */
function refusal(error: unknown, fallback: string): string {
  return error instanceof Error &&
    error.name === "ApplicationDocumentLibraryError" &&
    error.message.trim()
    ? error.message
    : fallback;
}

/**
 * The job's own letter from Shortlisted, read from the document library
 * alone: no runtime and no model start for a read.
 */
export async function readJobCoverLetter(
  input: unknown,
): Promise<JobCoverLetterState> {
  const { jobId } = GetJobCoverLetterInputSchema.parse(input);
  const { library } = await loadDocuments();
  return JobCoverLetterStateSchema.parse(
    await library.getJobCoverLetter(String(jobId)),
  );
}

/**
 * Keeps the person's exact words as the job's letter. Apply puts them on the
 * form unless the application gets its own later edit. Saving starts no fill
 * and no send.
 */
export async function saveJobCoverLetter(
  input: unknown,
): Promise<SaveJobCoverLetterResult> {
  const { jobId, text } = SaveJobCoverLetterInputSchema.parse(input);
  const job = getJobStore().getJob(jobId);
  if (!job)
    return SaveJobCoverLetterResultSchema.parse({
      saved: false,
      reason: JOB_GONE,
    });
  try {
    const { library, jobCoverLetterJob } = await loadDocuments();
    const letter = await library.saveJobCoverLetter({
      job: jobCoverLetterJob(job),
      text,
    });
    return SaveJobCoverLetterResultSchema.parse({ saved: true, letter });
  } catch (error) {
    return SaveJobCoverLetterResultSchema.parse({
      saved: false,
      reason: refusal(error, "The letter wasn’t saved. Try again."),
    });
  }
}

/**
 * Has Job Finder write the job's letter with the writer and facts Apply's
 * letters come from (saved profile, original resume, saved answers,
 * preferences and the posting), and keeps it as the job's letter.
 */
export async function draftJobCoverLetter(
  input: unknown,
): Promise<DraftJobCoverLetterResult> {
  const { jobId } = DraftJobCoverLetterInputSchema.parse(input);
  const jobs = getJobStore();
  const job = jobs.getJob(jobId);
  if (!job)
    return DraftJobCoverLetterResultSchema.parse({
      drafted: false,
      reason: JOB_GONE,
    });
  try {
    const { startJobFinderRuntime } = await import(
      "../services/job-finder/startup/runtime"
    );
    const { repository, aiClient } = await startJobFinderRuntime();
    const [
      profile,
      settings,
      searchPreferences,
      { writeJobCoverLetter },
      { readSavedApplicationAnswers },
      { library, jobCoverLetterJob },
    ] = await Promise.all([
      repository.getProfile(),
      repository.getSettings(),
      repository.getSearchPreferences(),
      import("@nestor/job-finder/applications"),
      import("@nestor/db/applications"),
      loadDocuments(),
    ]);
    const drafted = await library.draftJobCoverLetter({
      job: jobCoverLetterJob(job),
      profile,
      write: () =>
        writeJobCoverLetter({
          aiClient,
          job,
          profile,
          settings,
          searchPreferences,
          reusableAnswers: readSavedApplicationAnswers(jobs),
        }),
    });
    return DraftJobCoverLetterResultSchema.parse(
      drafted.ok
        ? { drafted: true, letter: drafted.letter }
        : { drafted: false, reason: drafted.reason },
    );
  } catch (error) {
    return DraftJobCoverLetterResultSchema.parse({
      drafted: false,
      reason: refusal(
        error,
        "Job Finder couldn’t write the letter right now. Try again.",
      ),
    });
  }
}
