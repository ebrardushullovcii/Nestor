import type {
  SubmissionEvidenceDestination,
  SubmissionOutcomeRecord,
  CandidateReusableAnswer,
  ApplicationAuthorityReadiness,
  ApproveCurrentApplicationAnswersInput,
  ApproveCurrentApplicationAnswersResult,
  ApplicationAuthorityEnvelope,
  ApplicationAuthorityEnvelopeMutationResult,
  CreateApplicationAuthorityEnvelopeInput,
  GetApplicationAuthorityEnvelopeInput,
  ListApplicationAuthorityEnvelopesInput,
  ListApplicationAuthorityEnvelopesResult,
  RevokeApplicationAuthorityEnvelopeInput,
  ResolveSubmissionOutcomeInput,
  ResolveSubmissionOutcomeResult,
  UpdateApplicationAuthorityEnvelopeInput,
  CandidateProfile,
} from "@nestor/contracts";
import type { SendGuards } from "@nestor/db/job-store";

export type JobFinderApplicationAuthorityErrorCode =
  | "unsupported_mode"
  | "approved_answers_required"
  | "active_authority_exists"
  | "invalid_clock"
  | "repository_unavailable";

/**
 * Safe, user-facing failures from authority management. The service does not
 * expose SQLite errors or accept a renderer-supplied lifecycle timestamp.
 */
export class JobFinderApplicationAuthorityError extends Error {
  readonly code: JobFinderApplicationAuthorityErrorCode;

  constructor(code: JobFinderApplicationAuthorityErrorCode, message: string) {
    super(message);
    this.name = "JobFinderApplicationAuthorityError";
    this.code = code;
  }
}

export interface JobFinderApplicationAuthorityService {
  getReadiness(): Promise<ApplicationAuthorityReadiness>;
  approveCurrentAnswers(
    input: ApproveCurrentApplicationAnswersInput,
  ): Promise<ApproveCurrentApplicationAnswersResult>;
  list(
    input?: ListApplicationAuthorityEnvelopesInput,
  ): Promise<ListApplicationAuthorityEnvelopesResult>;
  get(
    input: GetApplicationAuthorityEnvelopeInput,
  ): Promise<ApplicationAuthorityEnvelope | null>;
  create(
    input: CreateApplicationAuthorityEnvelopeInput,
  ): Promise<ApplicationAuthorityEnvelopeMutationResult>;
  update(
    input: UpdateApplicationAuthorityEnvelopeInput,
  ): Promise<ApplicationAuthorityEnvelopeMutationResult>;
  /** Atomically replaces a used grant while keeping its previous revision inspectable. */
  replaceUsed(
    input: UpdateApplicationAuthorityEnvelopeInput,
  ): Promise<ApplicationAuthorityEnvelopeMutationResult>;
  revoke(
    input: RevokeApplicationAuthorityEnvelopeInput,
  ): Promise<ApplicationAuthorityEnvelopeMutationResult>;
  resolveSubmissionOutcome(
    input: ResolveSubmissionOutcomeInput,
  ): Promise<ResolveSubmissionOutcomeResult>;
}

/** The send guards' records and the saved profile they are checked against. */
export type AuthorityRecords = SendGuards & {
  getProfileWithRevision(): Promise<{
    profile: CandidateProfile;
    revision: number;
  }>;
};

export interface CreateJobFinderApplicationAuthorityServiceOptions {
  readSavedAnswers?: () => readonly CandidateReusableAnswer[];
  repository?: AuthorityRecords;
  resolveRepository?: () => Promise<AuthorityRecords>;
  now?: () => string;
  idFactory?: () => string;
  releaseApplicationPage?: (resultId: string) => void;
  /**
   * The store's own record of a send, by the outcome's application id: the
   * receipt it saved and the best persisted address for the employer site.
   * Resolution is written back to the same row.
   */
  applicationSends?: {
    read(applicationRecordId: string): {
      receipt: SubmissionOutcomeRecord | null;
      destination: SubmissionEvidenceDestination | null;
    } | null;
    /** Whether `outcome` is the word on this exact uncertain send. */
    canResolve(
      applicationRecordId: string,
      outcome: SubmissionOutcomeRecord,
    ): boolean;
    resolve(
      applicationRecordId: string,
      outcome: SubmissionOutcomeRecord,
    ): void;
  };
}

export interface AuthorityServiceContext {
  withMutationLock: <T>(operation: () => Promise<T>) => Promise<T>;
  resolveRepository: () => Promise<AuthorityRecords>;
  readSavedAnswers: () => readonly CandidateReusableAnswer[];
  deriveReadiness: (
    repository: AuthorityRecords,
  ) => Promise<ApplicationAuthorityReadiness>;
  now: () => string;
  idFactory: () => string;
  options: CreateJobFinderApplicationAuthorityServiceOptions;
}
