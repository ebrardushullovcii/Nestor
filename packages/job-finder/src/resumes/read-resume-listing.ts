import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  isAiProviderRateLimited,
  isAiServiceBusy,
} from "@nestor/ai-providers";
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

/** The posting could not be read or verified live (e.g. bot wall or error page). */
export class PostingUnreadableError extends Error {
  override name = "PostingUnreadableError";
}

/** Live posting verification failed transiently (network/browser error, not a model verdict). */
export class PostingVerificationTransientError extends Error {
  override name = "PostingVerificationTransientError";

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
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

/** True for recoverable live-read failures (unreadable bot walls / transient errors), never model verdicts. */
export function isRecoverablePostingReadError(error: unknown): boolean {
  return (
    error instanceof PostingUnreadableError ||
    error instanceof PostingVerificationTransientError
  );
}

/**
 * Queued shortlist writing, manual rewrites, on-demand Apply writing, and
 * retired drafts all verify the live posting before invoking `resume_writer`
 * whenever a browser posting reader is configured. Stored Fit and prior
 * application history are passed to the live reader model as facts rather than
 * vetoing in code. Real verdicts (closed, ineligible, wrong-role) always throw
 * with zero `resume_writer` calls. Recoverable read failures (`unreadable` bot
 * walls and transient browser/read errors) throw typed recoverable errors on
 * the shortlist path (0 `resume_writer` calls while keeping the job appliable)
 * and may fall back to saved text on Apply when `fallbackToSavedOnReadError`
 * is enabled so the Apply agent can judge on the live employer page.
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
      /**
       * When true (Apply path), fall back to saved posting text on recoverable
       * read errors (`unreadable` / transient browser errors) so Apply can open
       * the live employer page and judge or hand off interactively. Never
       * bypasses real model verdicts or AI provider failures.
       */
      fallbackToSavedOnReadError?: boolean;
    } = {},
  ) {
    const saved = hasPostingText(job, job.description);
    if (!deps.readPosting) {
      if (saved) return job;
      throw new Error("Browser reading is unavailable.");
    }
    try {
      return await readListing(job, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (
        options.fallbackToSavedOnReadError &&
        saved &&
        isRecoverablePostingReadError(error)
      ) {
        return job;
      }
      throw error;
    }
  };

  async function readListing(job: JobDetail, signal: AbortSignal) {
    if (!deps.readPosting) throw new Error("Browser reading is unavailable.");
    let posting;
    try {
      posting = await deps.readPosting(job, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof PostingClosedError ||
        error instanceof PostingIneligibleError ||
        error instanceof PostingMismatchError ||
        error instanceof PostingUnreadableError ||
        error instanceof PostingVerificationTransientError ||
        getRejectedModelRequest(error) ||
        getAiProviderAccessFailure(error) ||
        isAiProviderRateLimited(error) ||
        isAiServiceBusy(error)
      ) {
        throw error;
      }
      throw new PostingVerificationTransientError(
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    }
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
      if (rejection.category === "unreadable")
        throw new PostingUnreadableError(
          `The posting could not be verified: ${rejection.reason}`,
        );
    }
    if (!hasPostingText(job, posting.description)) {
      throw new PostingUnreadableError(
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
