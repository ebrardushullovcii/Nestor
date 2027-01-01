import type { Statements } from "../../shared/statements";
import { normalizeUrl } from "../../postings/urls";
import type { SamePostingMergeReport } from "../../shared/store";
import {
  clearNonPostingLinks,
  rebuildListingKeys,
  indexCanonicalListings,
  indexRecordedTargets,
  indexObservedTargets,
  mergeCanonicalGroups,
} from "./same-posting-canonical";
import {
  mergePostingNumberGroups,
  collectRequisitionGroups,
  mergeRequisitionGroups,
} from "./same-posting-numbers";
import {
  mergeRedirectedListings,
  indexRoleGroups,
  mergeRoleGroups,
} from "./same-posting-roles";
import type { MergeReferenceState, MergeListing } from "./same-posting-pair";
import { untangleSteps } from "./same-posting-untangle";

/**
 * Gives every saved job its employer-and-title key, then joins jobs that are
 * one posting seen on several boards, by the same rule a search uses when it
 * saves: same employer and title, no shared board, no different employer
 * apply target, and exactly one such earlier job. Every application,
 * tracker entry, resume, sighting and move moves to the kept job. A pair
 * where both jobs have their own record in a one-per-job table (two
 * applications, two tracker entries, two resumes) stays apart and is
 * reported. Safe to run again: merged jobs no longer exist.
 */
/**
 * The startup join of saved postings, pausing after each small piece of work.
 * It reads every saved job, which takes seconds on a large list, so the app
 * runs it a few milliseconds at a time (`runInSlices`). Each pause leaves the
 * saved jobs whole: a pair is joined within one piece.
 */
export function* samePostingMergeSteps(
  sql: Statements,
): Generator<undefined, SamePostingMergeReport> {
  const report: SamePostingMergeReport = {
    untangled: yield* untangleSteps(sql),
    merged: [],
    keptApart: [],
  };
  const addKey = sql(
    "INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)",
  );
  const exists = sql("SELECT stage, hide_owner FROM jobs WHERE id = ?");
  const mergeState: MergeReferenceState = { references: null };
  const apart = new Set<string>();
  const mergedInto = new Map<number, number>();
  const resolve = (id: number): number => {
    let current = id;
    while (mergedInto.has(current)) current = mergedInto.get(current)!;
    return current;
  };

  yield* clearNonPostingLinks(sql);

  const allJobs = sql(
    "SELECT id, company, title, location, url, apply_url, stage, hide_owner FROM jobs ORDER BY id",
  ).all() as MergeListing[];
  const jobsById = new Map(allJobs.map((job) => [job.id, job]));
  const jobOwnUrlNorm = new Map(
    allJobs.map((job) => [job.id, normalizeUrl(job.url)]),
  );
  const jobUrlsForAlias = (first: number, second: number): string[] =>
    (
      sql(
        `SELECT url FROM jobs WHERE id IN (?, ?)
         UNION
         SELECT url FROM job_sightings WHERE job_id IN (?, ?)`,
      ).all(first, second, first, second) as { url: string }[]
    ).map((row) => row.url);

  yield* rebuildListingKeys(sql, jobOwnUrlNorm, addKey);

  const { canonicalGroups, registerCanonical, atsJobIds } =
    yield* indexCanonicalListings(sql, allJobs, jobsById);

  const { followedCanonicalUrls } = yield* indexRecordedTargets(
    jobsById,
    registerCanonical,
    sql,
  );

  yield* indexObservedTargets({ sql, jobsById, atsJobIds, registerCanonical });
  yield* mergeCanonicalGroups({
    canonicalGroups,
    addKey,
    resolve,
    sql,
    jobsById,
    exists,
    apart,
    followedCanonicalUrls,
    jobUrlsForAlias,
    mergeState,
    report,
    mergedInto,
  });

  yield* mergePostingNumberGroups({
    sql,
    resolve,
    exists,
    apart,
    mergeState,
    report,
    mergedInto,
  });

  const { reqGroups } = yield* collectRequisitionGroups({
    sql,
    exists,
    resolve,
    addKey,
    allJobs,
    jobsById,
  });
  yield* mergeRequisitionGroups({
    reqGroups,
    resolve,
    exists,
    jobsById,
    sql,
    apart,
    mergeState,
    report,
    mergedInto,
  });

  yield* mergeRedirectedListings({
    sql,
    resolve,
    exists,
    apart,
    mergeState,
    report,
    mergedInto,
    addKey,
  });
  const { groups } = yield* indexRoleGroups(report, sql, addKey);
  yield* mergeRoleGroups({
    groups,
    resolve,
    exists,
    sql,
    apart,
    mergeState,
    report,
    mergedInto,
  });
  if (report.merged.length > 0) {
    sql(
      "UPDATE job_stage_counts SET n = (SELECT COUNT(*) FROM jobs WHERE jobs.stage = job_stage_counts.stage)",
    ).run();
    sql(
      "UPDATE tracker_counts SET n = (SELECT COUNT(*) FROM tracker WHERE tracker.status = tracker_counts.status AND tracker.archived_at IS NULL)",
    ).run();
  }
  return report;
}
