import { createHash } from "node:crypto";
import type {
  ApplicationDocumentRevision,
  ApplicationQuestionRecord,
  ApplicationRecord,
  CandidateProfile,
  SavedJob,
} from "@nestor/contracts";
import type { CandidateAssetLibrary } from "../candidate-asset-library";
export interface ApplicationDocumentIndex {
  version: 1;
  revisions: ApplicationDocumentRevision[];
}

export interface ApplicationDocumentGrounding {
  profile: CandidateProfile;
  job: SavedJob;
  /** Only the record's identity is kept with the document. */
  applicationRecord: Pick<ApplicationRecord, "id" | "jobId">;
  question: ApplicationQuestionRecord | null;
}

/** The posting facts a job's own letter is stored and ranked against. */
export type JobCoverLetterJob = Pick<
  SavedJob,
  | "id"
  | "sourceJobId"
  | "canonicalUrl"
  | "title"
  | "company"
  | "description"
  | "summary"
  | "keySkills"
  | "responsibilities"
  | "minimumQualifications"
  | "preferredQualifications"
>;

/** Why a draft that finished after the person saved their own letter was dropped. */
export const JOB_COVER_LETTER_EDIT_KEPT =
  "You saved your own cover letter while the draft was being written, so your letter was kept and the draft was not saved.";

export class ApplicationDocumentLibraryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApplicationDocumentLibraryError";
  }
}

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** A null record is the job's own letter, saved before any application. */
export function documentJob(
  job: Pick<
    SavedJob,
    "id" | "sourceJobId" | "canonicalUrl" | "title" | "company" | "description"
  >,
  applicationRecord: ApplicationDocumentGrounding["applicationRecord"] | null,
): ApplicationDocumentRevision["job"] {
  if (applicationRecord && applicationRecord.jobId !== job.id) {
    throw new ApplicationDocumentLibraryError(
      "The application record does not belong to the selected job.",
    );
  }
  return {
    jobId: job.id,
    applicationRecordId: applicationRecord?.id ?? null,
    sourceJobId: job.sourceJobId,
    canonicalUrl: job.canonicalUrl,
    title: job.title,
    company: job.company,
    jobDigest: digest({
      id: job.id,
      sourceJobId: job.sourceJobId,
      canonicalUrl: job.canonicalUrl,
      title: job.title,
      company: job.company,
      description: job.description,
    }),
  };
}

export interface ApplicationDocumentLibraryState {
  readonly rootDirectory: string;
  readonly candidateAssets: CandidateAssetLibrary;
  readonly now: () => Date;
  cachedIndex: { key: string; index: ApplicationDocumentIndex } | null;
  writeQueue: Promise<void>;
}
