import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  isAiProviderAccessMessage,
  isAiProviderRateLimited,
  isAiServiceBusy,
} from "@nestor/ai-providers";
import {
  resumePostingMessage,
  type JobDetail,
  type ResumePostingResult,
} from "@nestor/contracts";
import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import { listingIdentity } from "../job-search/listing-read-identity";
import type { PostingReader } from "../job-search/browser-posting-reader";
import {
  PostingAccessBlockedError,
  PostingAiAccessError,
} from "../job-search/posting-read-errors";
import { recordEmployerPageLocation } from "../job-search/employer-page-location";

export { PostingAccessBlockedError, PostingAiAccessError };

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

class PostingVerdictError extends Error {
  readonly postingResult: ResumePostingResult;

  constructor(
    category: ResumePostingResult["category"],
    detail:
      | string
      | {
          reason: string;
          exclusionKind?: ResumePostingResult["exclusionKind"];
        },
  ) {
    const reason = typeof detail === "string" ? detail : detail.reason;
    super(
      typeof detail === "string"
        ? detail
        : resumePostingMessage({ category, reason }),
    );
    this.postingResult = {
      category,
      reason,
      ...(category === "person_exclusion" &&
      typeof detail !== "string" &&
      detail.exclusionKind
        ? { exclusionKind: detail.exclusionKind }
        : {}),
    };
  }
}

/** The posting says it is closed; no resume is written for it. */
export class PostingClosedError extends PostingVerdictError {
  override name = "PostingClosedError";

  constructor(detail: string | { reason: string }) {
    super("closed", detail);
  }
}

/** The posting link opened a different role than requested; no resume is written for it. */
export class PostingMismatchError extends PostingVerdictError {
  override name = "PostingMismatchError";

  constructor(detail: string | { reason: string }) {
    super("mismatch", detail);
  }
}

/** The posting could not be read or verified live (e.g. bot wall or error page). */
export class PostingUnreadableError extends Error {
  override name = "PostingUnreadableError";
}

/** Live posting verification failed transiently (network/browser error, not a model verdict). */
class PostingVerificationTransientError extends Error {
  override name = "PostingVerificationTransientError";

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/**
 * The posting is waitlisted/closed-intake, region-ineligible, or excluded by
 * an active employer cooldown or cap; no resume is written for it.
 */
export class PostingIneligibleError extends PostingVerdictError {
  override name = "PostingIneligibleError";
  readonly exclusionKind?: "duplicate" | "cooldown" | "language" | undefined;

  constructor(
    category: ResumePostingResult["category"],
    detail:
      | string
      | {
          reason: string;
          exclusionKind?: "duplicate" | "cooldown" | "language" | undefined;
        },
  ) {
    super(category, detail);
    if (typeof detail !== "string" && detail.exclusionKind) {
      this.exclusionKind = detail.exclusionKind;
    }
  }
}

/** True for recoverable live-read failures (unreadable bot walls / transient errors), never model verdicts. */
export function isRecoverablePostingReadError(
  error: unknown,
): error is
  | PostingUnreadableError
  | PostingAccessBlockedError
  | PostingVerificationTransientError {
  return (
    error instanceof PostingUnreadableError ||
    error instanceof PostingAccessBlockedError ||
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
  store?: Pick<
    JobStore,
    "sql" | "getJob" | "transaction" | "recordEmployerPageLocation" | "notify"
  >;
  resumes: Pick<ResumeStore, "saveListing">;
  readPosting?: PostingReader;
}) {
  const resumes = deps.resumes;
  function readStoredClosureRow(jobId: number) {
    return deps.store
      ? (deps.store
          .sql("SELECT stage, hide_owner, stage_note FROM jobs WHERE id = ?")
          .get(jobId) as
          | {
              stage: JobDetail["stage"];
              hide_owner: string | null;
              stage_note: string | null;
            }
          | undefined)
      : undefined;
  }

  function readKnownClosure(
    job: JobDetail,
    storedClosureRow = readStoredClosureRow(job.id),
  ): { closed: boolean; note: string | null } {
    // Use the current DB row as closure authority whenever it exists so a
    // stale in-flight JobDetail snapshot cannot re-close a reopened posting.
    const effectiveNote = storedClosureRow
      ? storedClosureRow.stage_note
      : job.stageNote;
    if (effectiveNote?.startsWith("Duplicate ")) {
      return { closed: false, note: null };
    }
    const closed = storedClosureRow
      ? Boolean(
          storedClosureRow.stage_note?.startsWith("Closed:") ||
          storedClosureRow.hide_owner === "closed_listing",
        )
      : Boolean(job.stageNote?.startsWith("Closed:"));
    return {
      closed,
      note: closed ? effectiveNote?.trim() || null : null,
    };
  }

  return async function withListing(
    job: JobDetail,
    signal: AbortSignal,
    options: {
      /**
       * When true (Apply path), fall back to saved posting text on recoverable
       * read errors (`unreadable` / transient browser errors) so Apply can open
       * the live employer page and judge or hand off interactively. Never
       * bypasses real model verdicts, known-closed postings, or AI provider failures.
       */
      fallbackToSavedOnReadError?: boolean;
      /** Shortlist writes own a lease. Apply reads before claiming one. */
      assertCurrent?: () => void;
    } = {},
  ) {
    const saved = hasPostingText(job, job.description);
    if (!deps.readPosting) {
      const closure = readKnownClosure(job);
      if (closure.closed) {
        throw new PostingClosedError(
          closure.note ?? "The posting is closed; no resume was written.",
        );
      }
      if (saved) return job;
      throw new PostingVerificationTransientError(
        "Browser reading is unavailable.",
      );
    }
    try {
      return await readListing(job, signal, options.assertCurrent);
    } catch (error) {
      signal.throwIfAborted();
      if (
        options.fallbackToSavedOnReadError &&
        saved &&
        isRecoverablePostingReadError(error)
      ) {
        const closure = readKnownClosure(job);
        if (closure.closed) {
          throw new PostingClosedError(
            closure.note ??
              "The posting is closed and could not be verified as reopened; no resume was written.",
          );
        }
        return job;
      }
      throw error;
    }
  };

  async function readListing(
    job: JobDetail,
    signal: AbortSignal,
    assertCurrent?: () => void,
  ) {
    if (!deps.readPosting)
      throw new PostingVerificationTransientError(
        "Browser reading is unavailable.",
      );
    let posting;
    try {
      posting = await deps.readPosting(job, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof PostingClosedError ||
        error instanceof PostingIneligibleError ||
        error instanceof PostingMismatchError ||
        error instanceof PostingAccessBlockedError ||
        error instanceof PostingAiAccessError ||
        error instanceof PostingUnreadableError ||
        error instanceof PostingVerificationTransientError ||
        getRejectedModelRequest(error) ||
        getAiProviderAccessFailure(error) ||
        (error instanceof Error && isAiProviderAccessMessage(error.message)) ||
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
      throw new PostingMismatchError(posting.requestedListingMatch);
    const hasText = hasPostingText(job, posting.description);
    const samePostingEstablished =
      posting.requestedListingMatch?.same === true ||
      listingIdentity(job).matchesKnownUrl(posting);
    const evidence = posting.employerPageLocation;
    const store = deps.store;
    if (
      store &&
      (samePostingEstablished || posting.matchedByListingUrl) &&
      evidence
    ) {
      // A restriction exits before saveListing. Record the same evidence for
      // both outcomes, preserving a newer observation made during this read.
      job = store.transaction(() => {
        assertCurrent?.();
        const current = store.getJob(job.id);
        if (
          !current ||
          current.url !== job.url ||
          current.applyUrl !== job.applyUrl ||
          current.stageChangedAt !== job.stageChangedAt
        )
          return job;
        if (
          JSON.stringify(current.facts.employerPageLocation) !==
          JSON.stringify(job.facts.employerPageLocation)
        ) {
          return current;
        }
        recordEmployerPageLocation(store, job.id, evidence);
        return store.getJob(job.id)!;
      });
    } else {
      assertCurrent?.();
    }
    const rejection = posting.searchRejection;
    if (rejection) {
      if (rejection.category === "closed")
        throw new PostingClosedError(rejection);
      if (
        rejection.category === "not_a_listing" ||
        rejection.category === "place" ||
        rejection.category === "person_exclusion"
      )
        throw new PostingIneligibleError(rejection.category, rejection);
      if (rejection.category === "unreadable")
        throw new PostingUnreadableError(
          `The posting could not be verified: ${rejection.reason}`,
        );
    }
    if (!hasText) {
      throw new PostingUnreadableError("The full listing could not be read.");
    }
    const storedClosureRow = readStoredClosureRow(job.id);
    const isCurrentlyClosed = readKnownClosure(job, storedClosureRow).closed;
    if (isCurrentlyClosed && !samePostingEstablished) {
      throw new PostingMismatchError(
        "The listing opened a different URL without confirming it is the same posting. Check the job link before writing its resume.",
      );
    }
    const fromPosting = (value: string[], fallback: string[]) =>
      value.length > 0 ? value : fallback;
    // A verified live open read supersedes any earlier unavailability,
    // generic-redirect, or active-feed-absence observation stored on the listing.
    const {
      atsAvailabilityEvidence: _staleAtsAvailability,
      applyLinkRedirectEvidence: _staleRedirect,
      activeFeedEvidence: existingActiveFeedEvidence,
      ...retainedFacts
    } = job.facts;
    void _staleAtsAvailability;
    void _staleRedirect;
    const retainedActiveFeedEvidence =
      existingActiveFeedEvidence &&
      !existingActiveFeedEvidence.absentFromLatestCompleteRead
        ? existingActiveFeedEvidence
        : undefined;
    const facts = {
      ...retainedFacts,
      ...(retainedActiveFeedEvidence
        ? { activeFeedEvidence: retainedActiveFeedEvidence }
        : {}),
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
    let reopenedRow:
      | { stage: JobDetail["stage"]; stage_note: string | null }
      | undefined;
    if (deps.store && samePostingEstablished) {
      // Advance verified_open_at unconditionally past any historical closed
      // application/resume timestamps so startup RECONCILE_CLOSED_JOBS_SQL
      // respects this verified live open read even after a manual moveJobs
      // restore, without erasing historical application/resume facts or
      // reopening duplicate-retired rows. Run before saveListing so a reopened
      // listing is no longer marked hide_owner='closed_listing' when saveListing
      // evaluates whether fit_stale should be marked view-deferred (4).
      const latestTs = deps.store
        .sql(
          `SELECT MAX(ts) AS maxTs FROM (
             SELECT updated_at AS ts FROM applications WHERE job_id = ?
             UNION ALL
             SELECT updated_at AS ts FROM resumes WHERE job_id = ?
             UNION ALL
             SELECT stage_at AS ts FROM jobs WHERE id = ?
           )`,
        )
        .get(job.id, job.id, job.id) as { maxTs: number | null } | undefined;
      const reopenedAt = Math.max(Date.now(), (latestTs?.maxTs ?? 0) + 1);
      reopenedRow = deps.store
        .sql(
          `UPDATE jobs
           SET stage = CASE
                 WHEN stage = 'hidden'
                   AND hide_owner = 'closed_listing'
                   AND COALESCE(stage_note, '') NOT LIKE 'Duplicate %' THEN
                   COALESCE(
                     closed_from_stage,
                     CASE
                       WHEN EXISTS (SELECT 1 FROM resumes WHERE job_id = jobs.id)
                         OR EXISTS (
                           SELECT 1
                           FROM job_move_items m
                           JOIN job_moves mv ON mv.id = m.move_id
                           WHERE m.job_id = jobs.id AND mv.to_stage = 'shortlisted'
                         )
                       THEN 'shortlisted'
                       ELSE 'found'
                     END
                   )
                 ELSE stage
               END,
               stage_at = CASE
                 WHEN stage = 'hidden'
                   AND hide_owner = 'closed_listing'
                   AND COALESCE(stage_note, '') NOT LIKE 'Duplicate %' THEN ?
                 ELSE stage_at
               END,
               verified_open_at = ?,
               closed_from_stage = CASE
                 WHEN hide_owner = 'closed_listing'
                   AND COALESCE(stage_note, '') NOT LIKE 'Duplicate %' THEN NULL
                 ELSE closed_from_stage
               END,
               hide_owner = CASE
                 WHEN hide_owner = 'closed_listing'
                   AND COALESCE(stage_note, '') NOT LIKE 'Duplicate %' THEN NULL
                 ELSE hide_owner
               END,
               stage_note = CASE
                 WHEN (hide_owner = 'closed_listing' AND COALESCE(stage_note, '') NOT LIKE 'Duplicate %')
                   OR stage_note LIKE 'Closed:%' THEN NULL
                 ELSE stage_note
               END
           WHERE id = ?
           RETURNING stage, stage_note`,
        )
        .get(reopenedAt, reopenedAt, job.id) as
        | { stage: JobDetail["stage"]; stage_note: string | null }
        | undefined;
    }
    resumes.saveListing(job.id, posting.description, facts);
    if (
      deps.store &&
      samePostingEstablished &&
      isCurrentlyClosed &&
      reopenedRow
    ) {
      deps.store.notify?.({
        cause: "stage",
        stages:
          job.stage !== reopenedRow.stage
            ? [job.stage, reopenedRow.stage]
            : [reopenedRow.stage],
        ids: [job.id],
        searchId: null,
      });
      return {
        ...job,
        stage: reopenedRow.stage,
        stageNote: reopenedRow.stage_note,
        description: posting.description,
        facts,
      };
    }
    return { ...job, description: posting.description, facts };
  }
}
