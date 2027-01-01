import { randomUUID } from "node:crypto";
import {
  ApplicationDocumentRevisionSchema,
  type ApplicationDocumentRevision,
  type CandidateProfile,
  type JobCoverLetter,
} from "@nestor/contracts";
import {
  collectGroundedEvidence,
  selectRelevantEvidence,
} from "./grounded-cover-letters";
import {
  readIndex,
  runExclusive,
} from "./document-index";

import { storeApproved } from "./document-approval";
import {
  type JobCoverLetterJob,
  JOB_COVER_LETTER_EDIT_KEPT,
  digest,
  documentJob,
  type ApplicationDocumentIndex,
  type ApplicationDocumentLibraryState,
} from "./document-library-state";

function toJobCoverLetter(
  document: ApplicationDocumentRevision,
): JobCoverLetter {
  return {
    text: document.content,
    savedAt: document.approvedAt ?? document.updatedAt,
    authorship: document.authorship,
    revision: document.revision,
  };
}

/** Latest first; revision breaks a tie within one document. */
function byApprovedAtDescending(
  left: ApplicationDocumentRevision,
  right: ApplicationDocumentRevision,
) {
  return (
    (right.approvedAt ?? "").localeCompare(left.approvedAt ?? "") ||
    right.revision - left.revision
  );
}

/**
 * The letter the next fill or send of this application puts on the form.
 * The person's own words win over any draft: whichever they saved last,
 * an edit for this application or the job's letter in Shortlisted. With no
 * edit of theirs, this application's draft comes first, then the job's
 * draft from Shortlisted, then the latest letter approved for another
 * application of the same job. Null means Apply writes one.
 */
export async function getLatestApprovedCoverLetter(
  state: ApplicationDocumentLibraryState,
  jobId: string,
  applicationRecordId?: string,
) {
  const approved = approvedCoverLetters(await readIndex(state), jobId);
  const own =
    applicationRecordId === undefined
      ? undefined
      : approved.find(
          (document) =>
            document.job.applicationRecordId === applicationRecordId,
        );
  const jobLetter = approved.find(
    (document) => document.job.applicationRecordId === null,
  );
  // Each is its document's latest approved revision, so a later draft the
  // person asked for in the same place still replaces their earlier edit.
  // The sort is stable: on an exact tie the application's own edit wins.
  const [latestEdit] = [own, jobLetter]
    .filter(
      (document): document is ApplicationDocumentRevision =>
        document?.authorship === "user_edited",
    )
    .sort((left, right) =>
      (right.approvedAt ?? "").localeCompare(left.approvedAt ?? ""),
    );
  return structuredClone(latestEdit ?? own ?? jobLetter ?? approved[0] ?? null);
}

/** The job's own letter from Shortlisted: its latest saved revision. */
export async function getJobCoverLetter(
  state: ApplicationDocumentLibraryState,
  jobId: string,
): Promise<JobCoverLetter | null> {
  const latest = approvedCoverLetters(await readIndex(state),
    jobId,
  ).find((document) => document.job.applicationRecordId === null);
  return latest ? toJobCoverLetter(latest) : null;
}

/**
 * Saves the person's exact words as the job's own letter, before any
 * application exists. No profile-based generation runs here.
 */
export function saveJobCoverLetter(
  state: ApplicationDocumentLibraryState,
  input: {
    job: JobCoverLetterJob;
    text: string;
  },
): Promise<JobCoverLetter> {
  const content = input.text.trim();
  return storeJobCoverLetter(state, input.job, content, "user_edited", [
    {
      id: `user_edit.${digest(content)}`,
      source: "user_edit",
      label: "Your edit in Shortlisted",
      text: "You saved this wording for this job.",
    },
  ]);
}

/**
 * Has Job Finder write the job's own letter and keeps it as the letter
 * Apply uses. `write` is the same writer Apply's letters come from; the
 * profile evidence stored with the draft is read before it runs, so a
 * profile with nothing to write from costs no model call.
 */
export async function draftJobCoverLetter(
  state: ApplicationDocumentLibraryState,
  input: {
    job: JobCoverLetterJob;
    profile: CandidateProfile;
    write: () => Promise<
      { ok: true; text: string } | { ok: false; reason: string }
    >;
  },
): Promise<
  { ok: true; letter: JobCoverLetter } | { ok: false; reason: string }
> {
  const evidence = selectRelevantEvidence({
    evidence: collectGroundedEvidence(input.profile),
    job: input.job,
    question: null,
    maxEntries: 8,
  });
  // The letter as it stood when writing began. Writing takes a while, and
  // the person may save their own words meanwhile; the draft never saw
  // them, so it must not replace them.
  const startedAfterRevision = await runExclusive(
    state,
    async () =>
      latestJobCoverLetter(await readIndex(state), input.job.id)
        ?.revision ?? 0,
  );
  const written = await input.write();
  if (!written.ok) return written;
  const letter = await storeJobCoverLetter(
    state,
    input.job,
    written.text.trim(),
    "system_grounded",
    evidence,
    startedAfterRevision,
  );
  return letter
    ? { ok: true, letter }
    : { ok: false, reason: JOB_COVER_LETTER_EDIT_KEPT };
}

function approvedCoverLetters(index: ApplicationDocumentIndex, jobId: string) {
  return index.revisions
    .filter(
      (document) =>
        document.kind === "cover_letter" &&
        document.job.jobId === jobId &&
        document.status !== "proposed" &&
        document.approvedAt !== null,
    )
    .sort(byApprovedAtDescending);
}

/** The latest revision of the job's own letter, saved or not. */
function latestJobCoverLetter(index: ApplicationDocumentIndex, jobId: string) {
  return index.revisions.findLast(
    (entry) =>
      entry.kind === "cover_letter" &&
      entry.job.jobId === jobId &&
      entry.job.applicationRecordId === null,
  );
}

function storeJobCoverLetter(
  state: ApplicationDocumentLibraryState,
  job: JobCoverLetterJob,
  content: string,
  authorship: ApplicationDocumentRevision["authorship"],
  evidence: ApplicationDocumentRevision["evidence"],
): Promise<JobCoverLetter>;

function storeJobCoverLetter(
  state: ApplicationDocumentLibraryState,
  job: JobCoverLetterJob,
  content: string,
  authorship: ApplicationDocumentRevision["authorship"],
  evidence: ApplicationDocumentRevision["evidence"],
  startedAfterRevision: number,
): Promise<JobCoverLetter | null>;

function storeJobCoverLetter(
  state: ApplicationDocumentLibraryState,
  job: JobCoverLetterJob,
  content: string,
  authorship: ApplicationDocumentRevision["authorship"],
  evidence: ApplicationDocumentRevision["evidence"],
  startedAfterRevision?: number,
): Promise<JobCoverLetter | null> {
  return runExclusive(state, async () => {
    const lineage = documentJob(job, null);
    const index = await readIndex(state);
    const previous = latestJobCoverLetter(index, lineage.jobId);
    if (
      startedAfterRevision !== undefined &&
      previous &&
      previous.revision > startedAfterRevision &&
      previous.authorship === "user_edited"
    ) {
      return null;
    }
    const timestamp = state.now().toISOString();
    const document = ApplicationDocumentRevisionSchema.parse({
      id: previous?.id ?? `application_document_${randomUUID()}`,
      revision: (previous?.revision ?? 0) + 1,
      kind: "cover_letter",
      status: "proposed",
      createdAt: previous?.createdAt ?? timestamp,
      updatedAt: timestamp,
      job: lineage,
      question: null,
      content,
      evidence,
      evidenceDigest: digest(evidence),
      authorship,
    });
    index.revisions.push(document);
    return toJobCoverLetter(await storeApproved(state, index, document));
  });
}
