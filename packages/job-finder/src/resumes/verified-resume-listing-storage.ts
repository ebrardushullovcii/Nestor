import type { JobDetail } from "@nestor/contracts";
import type { JobStore } from "@nestor/db/job-store";
import type { PostingReader } from "../job-search/posting-reads/browser-posting-reader";
import { recordEmployerPageLocation } from "../job-search/posting-reads/employer-page-location";

type ReadPosting = Awaited<ReturnType<PostingReader>>;
type ListingStore = Pick<
  JobStore,
  "sql" | "getJob" | "transaction" | "recordEmployerPageLocation"
>;

export function saveListingLocation(
  store: ListingStore | undefined,
  job: JobDetail,
  posting: ReadPosting,
  {
    samePostingEstablished,
    assertCurrent,
  }: {
    samePostingEstablished: boolean;
    assertCurrent: (() => void) | undefined;
  },
): JobDetail {
  const evidence = posting.employerPageLocation;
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
  return job;
}

export function mergeVerifiedListingFacts(
  job: JobDetail,
  posting: ReadPosting,
) {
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
  return facts;
}

export function markVerifiedListingOpen(
  store: ListingStore | undefined,
  job: JobDetail,
  samePostingEstablished: boolean,
) {
  let reopenedRow:
    | { stage: JobDetail["stage"]; stage_note: string | null }
    | undefined;
  if (store && samePostingEstablished) {
    // Advance verified_open_at unconditionally past any historical closed
    // application/resume timestamps so startup RECONCILE_CLOSED_JOBS_SQL
    // respects this verified live open read even after a manual moveJobs
    // restore, without erasing historical application/resume facts or
    // reopening duplicate-retired rows. Run before saveListing so a reopened
    // listing is no longer marked hide_owner='closed_listing' when saveListing
    // evaluates whether fit_stale should be marked view-deferred (4).
    const latestTs = store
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
    reopenedRow = store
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
  return reopenedRow;
}
