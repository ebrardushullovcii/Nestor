import type {
  ApplicationDocumentKind,
  ApplicationDocumentRevision,
  CandidateProfile,
  JobCoverLetter,
  JobDetail,
  ListApplicationDocumentsInput,
  SavedJob,
} from "@nestor/contracts";
import type { CandidateAssetLibrary } from "./candidate-asset-library";

import {
  getLatestApprovedCoverLetter,
  getJobCoverLetter,
  saveJobCoverLetter,
  draftJobCoverLetter,
} from "./documents/cover-letter-revisions";
import {
  edit,
  approve,
  saveEditedCoverLetter,
  getApproved,
  recordExport,
  buildDefaultFileName,
} from "./documents/document-approval";
import { list, propose } from "./documents/document-proposals";
import type {
  ApplicationDocumentLibraryState,
  ApplicationDocumentGrounding,
  JobCoverLetterJob,
} from "./documents/document-library-state";

/**
 * A saved job as its letter is stored, with the same identity Apply and
 * Applications give it (`toResumeJob`), so every letter for the job shares
 * one lineage.
 */
export function jobCoverLetterJob(job: JobDetail): JobCoverLetterJob {
  const id = String(job.id);
  return {
    id,
    sourceJobId: id,
    canonicalUrl: job.url,
    title: job.title,
    company: job.company,
    description: job.description || job.summary || job.title,
    summary: job.summary,
    keySkills: job.facts.keySkills,
    responsibilities: job.facts.responsibilities,
    minimumQualifications: job.facts.minimumQualifications,
    preferredQualifications: job.facts.preferredQualifications,
  };
}

export class ApplicationDocumentLibrary {
  private readonly state: ApplicationDocumentLibraryState;
  constructor(
    rootDirectory: string,
    candidateAssets: CandidateAssetLibrary,
    now: () => Date = () => new Date(),
  ) {
    this.state = {
      rootDirectory,
      candidateAssets,
      now,
      cachedIndex: null,
      writeQueue: Promise.resolve(),
    };
  }
  list(input: ListApplicationDocumentsInput) {
    return list(this.state, input);
  }

  /**
   * The letter the next fill or send of this application puts on the form.
   * The person's own words win over any draft: whichever they saved last,
   * an edit for this application or the job's letter in Shortlisted. With no
   * edit of theirs, this application's draft comes first, then the job's
   * draft from Shortlisted, then the latest letter approved for another
   * application of the same job. Null means Apply writes one.
   */
  getLatestApprovedCoverLetter(jobId: string, applicationRecordId?: string) {
    return getLatestApprovedCoverLetter(this.state, jobId, applicationRecordId);
  }

  /** The job's own letter from Shortlisted: its latest saved revision. */
  getJobCoverLetter(jobId: string): Promise<JobCoverLetter | null> {
    return getJobCoverLetter(this.state, jobId);
  }

  /**
   * Saves the person's exact words as the job's own letter, before any
   * application exists. No profile-based generation runs here.
   */
  saveJobCoverLetter(input: {
    job: JobCoverLetterJob;
    text: string;
  }): Promise<JobCoverLetter> {
    return saveJobCoverLetter(this.state, input);
  }

  /**
   * Has Job Finder write the job's own letter and keeps it as the letter
   * Apply uses. `write` is the same writer Apply's letters come from; the
   * profile evidence stored with the draft is read before it runs, so a
   * profile with nothing to write from costs no model call.
   */
  draftJobCoverLetter(input: {
    job: JobCoverLetterJob;
    profile: CandidateProfile;
    write: () => Promise<
      { ok: true; text: string } | { ok: false; reason: string }
    >;
  }): Promise<
    { ok: true; letter: JobCoverLetter } | { ok: false; reason: string }
  > {
    return draftJobCoverLetter(this.state, input);
  }

  propose(input: {
    kind: ApplicationDocumentKind;
    documentId?: string;
    /** Capture an attached or unchecked draft once without overwriting edits. */
    createDocumentId?: string;
    reviewReason?: string | null;
    expectedRevision?: number;
    grounding: ApplicationDocumentGrounding;
    /**
     * Text the model wrote from the same profile and posting. When absent the
     * draft is assembled from the selected evidence, as before.
     */
    writtenContent?: string | null;
  }): Promise<ApplicationDocumentRevision> {
    return propose(this.state, input);
  }

  edit(
    documentId: string,
    expectedRevision: number,
    content: string,
  ): Promise<ApplicationDocumentRevision> {
    return edit(this.state, documentId, expectedRevision, content);
  }

  approve(documentId: string, expectedRevision: number) {
    return approve(this.state, documentId, expectedRevision);
  }

  /** Save the person's exact revision directly. No profile-based generation
   * runs here, and a failed file import must not leave a generated draft. */
  saveEditedCoverLetter(input: {
    job: SavedJob;
    applicationRecord: ApplicationDocumentGrounding["applicationRecord"];
    text: string;
  }): Promise<ApplicationDocumentRevision> {
    return saveEditedCoverLetter(this.state, input);
  }

  getApproved(documentId: string, expectedRevision: number) {
    return getApproved(this.state, documentId, expectedRevision);
  }

  recordExport(documentId: string, expectedRevision: number) {
    return recordExport(this.state, documentId, expectedRevision);
  }

  buildDefaultFileName(document: ApplicationDocumentRevision) {
    return buildDefaultFileName(document);
  }
}

export {
  ApplicationDocumentLibraryError,
  JOB_COVER_LETTER_EDIT_KEPT,
  type ApplicationDocumentGrounding,
  type JobCoverLetterJob,
} from "./documents/document-library-state";
