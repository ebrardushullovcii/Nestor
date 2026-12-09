import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  isAiProviderRateLimited,
  isAiServiceBusy,
} from "@nestor/ai-providers";
import type { JobDetail } from "@nestor/contracts";
import {
  isSpecificApplyUrl,
  type JobStore,
  type ResumeStore,
} from "@nestor/db/job-store";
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
  store?: Pick<JobStore, "sql"> & Partial<Pick<JobStore, "notify">>;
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
          `The posting is excluded for this candidate: ${rejection.reason}`,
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
    const normalizeUrlKey = (
      value: string | null | undefined,
    ): string | null => {
      if (!value?.trim()) return null;
      try {
        const parsed = new URL(value.trim());
        // Preserve pathname case and non-empty hash routes (e.g. /jobs#/one vs /jobs#/two);
        // only normalize scheme/host case and strip trailing slashes on non-root paths.
        const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
        const hash = parsed.hash.length > 1 ? parsed.hash : "";
        return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}${hash}`;
      } catch {
        return value.trim().replace(/\/+$/u, "");
      }
    };
    const jobListingUrlKeys = new Set(
      [job.url, ...job.sightings.map((s) => s.url)]
        .map(normalizeUrlKey)
        .filter((key): key is string => Boolean(key)),
    );
    const jobSpecificApplyUrlKeys = new Set(
      [job.applyUrl, ...job.sightings.map((s) => s.applyUrl)]
        .filter((url): url is string => Boolean(url && isSpecificApplyUrl(url)))
        .map(normalizeUrlKey)
        .filter((key): key is string => Boolean(key)),
    );
    const postingCanonicalKey = normalizeUrlKey(posting.canonicalUrl);
    const postingApplyKey =
      posting.applicationUrl && isSpecificApplyUrl(posting.applicationUrl)
        ? normalizeUrlKey(posting.applicationUrl)
        : null;
    const postingUrlMatches =
      Boolean(
        postingCanonicalKey &&
        (jobListingUrlKeys.has(postingCanonicalKey) ||
          jobSpecificApplyUrlKeys.has(postingCanonicalKey)),
      ) ||
      Boolean(
        postingApplyKey &&
        (jobSpecificApplyUrlKeys.has(postingApplyKey) ||
          jobListingUrlKeys.has(postingApplyKey)),
      );
    const samePostingEstablished =
      posting.requestedListingMatch?.same === true || postingUrlMatches;
    const storedClosureRow = readStoredClosureRow(job.id);
    const isCurrentlyClosed = readKnownClosure(job, storedClosureRow).closed;
    if (isCurrentlyClosed && !samePostingEstablished) {
      throw new PostingMismatchError(
        "The listing opened a different URL without confirming it is the same posting. Check the job link before writing its resume.",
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
