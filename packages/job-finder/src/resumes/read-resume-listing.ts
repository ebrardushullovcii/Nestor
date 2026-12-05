import { getRejectedModelRequest } from "@nestor/ai-providers";
import type { JobDetail } from "@nestor/contracts";
import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import type { PostingReader } from "../internal/browser-listing-read";

const words = (value: string) =>
  value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether saved text says anything beyond the posting's own heading: its
 * title, employer and place. A results card often stores just that.
 */
export function hasPostingText(
  job: Pick<JobDetail, "title" | "company" | "location">,
  text: string,
): boolean {
  const heading = new Set(words(`${job.title} ${job.company} ${job.location}`));
  return words(text).some((word) => !heading.has(word));
}

/** The posting says it is closed; no resume is written for it. */
export class PostingClosedError extends Error {
  override name = "PostingClosedError";
}

/** The posting link opened a different role than requested; no resume is written for it. */
export class PostingMismatchError extends Error {
  override name = "PostingMismatchError";
}

export type PostingIneligibleReasonKind =
  | "waitlisted"
  | "region_ineligible"
  | "cooldown"
  | "skipped";

/**
 * The posting is waitlisted/closed-intake, region-ineligible, or excluded by
 * an active employer cooldown or cap; no resume is written for it.
 */
export class PostingIneligibleError extends Error {
  override name = "PostingIneligibleError";

  constructor(
    readonly reasonKind: PostingIneligibleReasonKind,
    message: string,
  ) {
    super(message);
  }
}

function hasStoredEligibilityOrClosureHistory(
  store: Pick<JobStore, "sql"> | undefined,
  job: JobDetail,
): boolean {
  if (!job.fitStale && job.fit?.limit?.kind === "eligibility") return true;
  if (!store) return false;
  const prior = store
    .sql(
      `SELECT posting_closed, disposition FROM applications
       WHERE job_id = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(job.id) as
    | { posting_closed: number; disposition: string | null }
    | undefined;
  return prior?.posting_closed === 1 || prior?.disposition === "skipped";
}

/**
 * Queued writing, on-demand Apply writing, and retired drafts all write from
 * the posting. Stored Fit and prior application history are passed to the live
 * reader model as facts rather than vetoing in code. Saved posting text is
 * reused in the background queue when complete and clean; Apply, explicit
 * user requests, missing/partial text, and postings with prior closure/skip/
 * eligibility history verify live before invoking `resume_writer`.
 */
export function createResumeListingReader(deps: {
  store?: Pick<JobStore, "sql">;
  resumes: Pick<ResumeStore, "saveListing">;
  readPosting?: PostingReader;
}) {
  const resumes = deps.resumes;
  return async function withListing(
    job: JobDetail,
    signal: AbortSignal,
    options: {
      /** Read the posting even when its text is saved, to verify it is open and eligible. */
      readFirst?: boolean;
    } = {},
  ) {
    const saved = hasPostingText(job, job.description);
    const shouldVerifyLive =
      Boolean(options.readFirst) ||
      !saved ||
      job.facts.fullListingRead === false ||
      (Boolean(deps.readPosting) &&
        hasStoredEligibilityOrClosureHistory(deps.store, job));
    if (!shouldVerifyLive) return job;
    try {
      return await readListing(job, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof PostingClosedError ||
        error instanceof PostingIneligibleError ||
        error instanceof PostingMismatchError ||
        getRejectedModelRequest(error)
      )
        throw error;
      // A failed read never blocks a job whose own text is saved; the
      // writer sees that this text may be partial.
      if (saved) return job;
      throw error;
    }
  };

  async function readListing(job: JobDetail, signal: AbortSignal) {
    if (!deps.readPosting) throw new Error("Browser reading is unavailable.");
    const posting = await deps.readPosting(job, signal);
    signal.throwIfAborted();
    // Check listing identity BEFORE searchRejection so a redirect to a
    // different rejected vacancy never closes or skips the requested job.
    if (posting.requestedListingMatch?.same === false)
      throw new PostingMismatchError(
        `The listing opened a different role: ${posting.requestedListingMatch.reason} Check the job link before writing its resume.`,
      );
    const rejection = posting.searchRejection;
    if (rejection) {
      if (rejection.category === "closed")
        throw new PostingClosedError(
          `The posting is closed: ${rejection.reason}`,
        );
      if (rejection.category === "not_a_listing")
        throw new PostingIneligibleError(
          "waitlisted",
          `The posting is not accepting active applications: ${rejection.reason}`,
        );
      if (rejection.category === "place")
        throw new PostingIneligibleError(
          "region_ineligible",
          `The posting is region-ineligible: ${rejection.reason}`,
        );
      if (rejection.category === "person_exclusion")
        throw new PostingIneligibleError(
          "cooldown",
          `The posting is excluded by employer history or cooldown: ${rejection.reason}`,
        );
    }
    if (!hasPostingText(job, posting.description)) {
      throw new Error(
        "The full listing could not be read. Try writing the resume again when the posting is available.",
      );
    }
    const fromPosting = (value: string[], fallback: string[]) =>
      value.length > 0 ? value : fallback;
    const facts = {
      ...job.facts,
      fullListingRead: true,
      keySkills: fromPosting(posting.keySkills, job.facts.keySkills),
      responsibilities: fromPosting(
        posting.responsibilities,
        job.facts.responsibilities,
      ),
      minimumQualifications: fromPosting(
        posting.minimumQualifications,
        job.facts.minimumQualifications,
      ),
      preferredQualifications: fromPosting(
        posting.preferredQualifications,
        job.facts.preferredQualifications,
      ),
    };
    resumes.saveListing(job.id, posting.description, facts);
    return { ...job, description: posting.description, facts };
  }
}
