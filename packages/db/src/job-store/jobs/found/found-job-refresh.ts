import type { StatementSync, SQLOutputValue } from "node:sqlite";
import type { FoundJob, JobStage, SourcePostingDate } from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import { sameNavigationUrl } from "../../postings/apply-targets";
import type { CachedPostingFacts } from "../duplicates/posting-facts";
import type { JobKeys, KeyMatch } from "../duplicates/posting-keys";
import {
  mergeListingDates,
  REPOST_MIN_ADVANCE_MS,
  REPOST_MAX_FUTURE_SKEW_MS,
} from "./found-job-dates";
import {
  readSavedListing,
  refreshFoundListing,
  compareListingSnapshot,
  rebindFoundListing,
} from "./found-job-snapshot";
import { buildFoundFactsPatch, refreshFoundDetails } from "./found-job-details";

export function refreshMatchedListing(input: {
  sql: Statements;
  id: number;
  applyUrl: string | null;
  incomingSourceDates: SourcePostingDate[];
  now: number;
  postedAt: number;
  otherBoard: boolean;
  fullRead: 1 | 0;
  job: FoundJob;
  held: boolean;
  workModes: number;
  oldListing: StatementSync;
  keys: JobKeys;
  rebindListing: StatementSync;
  cachedEntry: CachedPostingFacts | undefined;
  expectedWrites: number | undefined;
  existingSighting: Record<string, SQLOutputValue> | undefined;
  recountSources: StatementSync;
  knownSources: StatementSync;
  searchId: string | null;
  refreshDetails: StatementSync;
  merged: Set<number>;
  match: KeyMatch;
  alreadySaved: Set<number>;
  mergedStages: Set<JobStage>;
}) {
  const {
    sql,
    id,
    applyUrl,
    incomingSourceDates,
    now,
    postedAt,
    otherBoard,
    fullRead,
    searchId,
    merged,
    match,
    alreadySaved,
    mergedStages,
  } = input;
  const { existingRecord, existingFacts, existingFullRead } = readSavedListing(
    sql,
    id,
  );
  const sameCanonicalApplyUrl =
    existingRecord !== undefined &&
    ((existingRecord.apply_url === null && applyUrl === null) ||
      (existingRecord.apply_url !== null &&
        applyUrl !== null &&
        sameNavigationUrl(existingRecord.apply_url, applyUrl)));
  const {
    mergedSourceDates,
    authoritativePostedAt,
    sourceDateUpgradesPostedAt,
  } = mergeListingDates({
    existingFacts,
    existingRecord,
    incomingSourceDates,
    now,
    postedAt,
  });
  const verifiedRepostDateUpdate =
    !otherBoard &&
    fullRead === 1 &&
    existingRecord !== undefined &&
    existingRecord.posted_at > 0 &&
    postedAt > existingRecord.posted_at + REPOST_MIN_ADVANCE_MS &&
    postedAt <= now + REPOST_MAX_FUTURE_SKEW_MS;
  const snapshot = compareListingSnapshot({
    ...input,
    existingFacts,
    existingFullRead,
    existingRecord,
    sameCanonicalApplyUrl,
  });
  const rebound = rebindFoundListing({ ...input, ...snapshot, existingRecord });
  refreshFoundListing({
    ...input,
    ...snapshot,
    ...rebound,
    authoritativePostedAt,
    sourceDateUpgradesPostedAt,
    verifiedRepostDateUpdate,
  });
  const patch = buildFoundFactsPatch({
    ...input,
    ...snapshot,
    ...rebound,
    existingRecord,
    existingFacts,
    mergedSourceDates,
  });
  refreshFoundDetails({
    ...input,
    ...snapshot,
    ...patch,
    existingRecord,
    existingFullRead,
  });
  const { locationEvidenceChanged } = rebound;
  // Stage and application locks clear fit_stale. Keep the pending edit
  // through those locks until setFit records a replacement judgment.
  if (locationEvidenceChanged)
    sql(
      "UPDATE jobs SET location_fit_pending=1 WHERE id=? AND location_fit_pending=0",
    ).run(id);
  merged.add(id);
  if (searchId === null || match.found_by !== searchId) alreadySaved.add(id);
  mergedStages.add(match.stage);
}

/** A single atomic search observation. Keep any recorded closure intact. */
export function markVerifiedOpen(
  sql: Statements,
  ids: readonly number[],
  observedAt: number,
): void {
  if (!ids.length) return;
  sql(`UPDATE jobs
    SET verified_open_at = ?
    WHERE id IN (SELECT value FROM json_each(?))
      AND stage = 'found'
      AND hide_owner IS NULL
      AND (stage_note IS NULL OR stage_note NOT LIKE 'Closed:%')
      AND NOT EXISTS (
        SELECT 1 FROM applications a
        WHERE a.job_id = jobs.id
          AND (a.posting_closed = 1 OR a.error LIKE 'The posting is closed:%')
      )
      AND NOT EXISTS (
        SELECT 1 FROM resumes r
        WHERE r.job_id = jobs.id
          AND r.state = 'failed'
          AND r.error LIKE '%The posting is closed:%'
      )`).run(observedAt, JSON.stringify(ids));
}
