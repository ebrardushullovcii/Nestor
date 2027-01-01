import type {
  FoundJob,
  JobStage,
  SaveFoundJobsResult,
} from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import { sanitizeApplyUrl } from "../../postings/urls";
import { syncPostingFactsCache, postingFacts } from "../duplicates/posting-facts";
import { savedBoardCarriesNumber } from "../duplicates/posting-matches";
import { keysOf, type KeyMatch } from "../duplicates/posting-keys";
import { resolveFoundIdentity, type FoundJobRun } from "./found-job-identity";
import { readIncomingDates } from "./found-job-dates";
import {
  insertFoundListing,
  recordFoundSighting,
  advanceFoundFactsCache,
} from "./found-job-sightings";
import { refreshMatchedListing } from "./found-job-refresh";
import { toWorkModeMask } from "../list/job-list-filter";

/**
 * Writes one batch of found jobs in the caller's transaction. A job that
 * shares a key with a saved one is merged into it and keeps its stage, so a
 * repeat search adds only new jobs and never brings back a hidden one.
 */
export function writeFoundJobs(
  sql: Statements,
  searchId: string | null,
  jobs: readonly FoundJob[],
  now: number,
): SaveFoundJobsResult & { mergedStages: Set<JobStage> } {
  const batch = prepareFoundBatch(sql, searchId, now);
  for (const job of jobs) writeFoundJob(batch, job);
  const { added, hidden, merged, alreadySaved, ids, mergedStages } = batch;
  // A second sighting in this batch is a duplicate too. alreadySaved alone
  // distinguishes jobs that predate the current search.
  return {
    added,
    hidden,
    merged: [...merged],
    alreadySaved: [...alreadySaved],
    ids,
    mergedStages,
  };
}

function prepareFoundBatch(
  sql: Statements,
  searchId: string | null,
  now: number,
) {
  const added: number[] = [];
  const hidden: number[] = [];
  const merged = new Set<number>();
  const alreadySaved = new Set<number>();
  const mergedStages = new Set<JobStage>();
  const ids: number[] = [];
  const findKey = sql(
    "SELECT k.job_id, j.stage, j.found_by, j.company FROM job_keys k JOIN jobs j ON j.id = k.job_id WHERE k.key = ?",
  );
  const sameSite = sql(
    "SELECT 1 FROM job_sightings WHERE job_id = ? AND site = ? LIMIT 1",
  );
  const jobMatch = sql(
    "SELECT id AS job_id, stage, found_by FROM jobs WHERE id = ?",
  );
  const addKey = sql(
    "INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)",
  );
  const addSighting = sql(
    `INSERT INTO job_sightings (job_id, url, site, source_id, source_label, apply_url, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (job_id, url) DO UPDATE SET seen_at = excluded.seen_at,
       apply_url = CASE WHEN ? THEN excluded.apply_url ELSE coalesce(excluded.apply_url, apply_url) END`,
  );
  const insertJob = sql(
    `INSERT INTO jobs (stage, stage_at, stage_note, title, company, location, work_modes,
       salary_text, posted_at, found_at, seen_at, found_by, source_label, url, apply_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertDetails = sql(
    `INSERT INTO job_details (job_id, description, summary, seniority, employment_type,
       salary_min, salary_max, salary_currency, facts_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const refreshJob = (count: string) =>
    sql(
      `UPDATE jobs SET seen_at = max(seen_at, ?), last_seen_by = coalesce(?, last_seen_by),
       salary_text = coalesce(salary_text, ?),
       posted_at = CASE WHEN posted_at = 0 OR ? THEN ? ELSE posted_at END,
       apply_url = CASE WHEN ? THEN ? ELSE coalesce(apply_url, ?) END,
       work_modes = CASE WHEN work_modes = 0 THEN ? ELSE work_modes END,
       source_count = ${count}
     WHERE id = ?`,
    );
  const recountSources = refreshJob(
    "(SELECT count(DISTINCT site) FROM job_sightings WHERE job_id = ?)",
  );
  const knownSources = refreshJob("?");
  const existingSightingStmt = sql(
    "SELECT 1 FROM job_sightings WHERE job_id = ? AND url = ?",
  );
  const rebindListing = sql(
    `UPDATE jobs SET title=?, company=?, location=?, work_modes=?, salary_text=?, apply_url=? WHERE id=?`,
  );
  const oldListing = sql("SELECT url, apply_url FROM jobs WHERE id=?");
  const refreshDetails = sql(
    `UPDATE job_details SET
       description = CASE WHEN ? THEN ?
         WHEN coalesce(json_extract(facts_json, '$.fullListingRead'), 0) = 0 AND length(?) > length(description) THEN ?
         ELSE description END,
       facts_json = CASE WHEN ? THEN json_patch(
         CASE WHEN ? THEN json_set(facts_json, '$.employerPosting', json(?))
           ELSE facts_json END, ?
       ) ELSE facts_json END,
       summary = CASE WHEN ? THEN ? ELSE coalesce(summary, ?) END,
       seniority = CASE WHEN ? THEN ? ELSE coalesce(seniority, ?) END,
       employment_type = CASE WHEN ? THEN ? ELSE coalesce(employment_type, ?) END,
       salary_min = CASE WHEN ? THEN ? ELSE coalesce(salary_min, ?) END,
       salary_max = CASE WHEN ? THEN ? ELSE coalesce(salary_max, ?) END,
       salary_currency = CASE WHEN ? THEN ? ELSE coalesce(salary_currency, ?) END
     WHERE job_id = ?`,
  );
  return {
    sql,
    searchId,
    now,
    added,
    hidden,
    merged,
    alreadySaved,
    mergedStages,
    ids,
    findKey,
    sameSite,
    jobMatch,
    addKey,
    addSighting,
    insertJob,
    insertDetails,
    recountSources,
    knownSources,
    existingSightingStmt,
    rebindListing,
    oldListing,
    refreshDetails,
  };
}

function writeFoundJob(
  batch: ReturnType<typeof prepareFoundBatch>,
  job: FoundJob,
) {
  const {
    sql,
    now,
    findKey,
    sameSite,
    jobMatch,
    oldListing,
    existingSightingStmt,
  } = batch;
  const cache = syncPostingFactsCache(sql);
  const applyUrl = sanitizeApplyUrl(job.applyUrl);
  const fullRead = job.facts?.fullListingRead === true ? 1 : 0;
  const keys = keysOf({ ...job, applyUrl });
  // A board's redirect carried by another board names the board's
  // number: it neither finds nor keys the employer's requisition.
  for (const reqId of keys.formOnlyRequisitionIds)
    if (applyUrl && savedBoardCarriesNumber(sql, applyUrl, reqId, job.company))
      keys.requisitionIds.delete(reqId);
  const targetOwner = keys.target
    ? (findKey.get(`url:${keys.target}`) as KeyMatch | undefined)
    : undefined;
  const mirrors = new Map<number, KeyMatch>();
  const incomingFacts = () => {
    if (!run.incomingEntry) {
      run.incomingEntry = postingFacts({ ...job, apply_url: applyUrl });
      if (job.sourceJobId?.trim())
        run.incomingEntry.facts.sourceIds.set(
          job.sourceId,
          new Set([job.sourceJobId.trim().toLowerCase()]),
        );
      for (const reqId of keys.requisitionIds)
        run.incomingEntry.facts.requisitionIds.add(reqId);
    }
    return run.incomingEntry.facts;
  };
  const otherMatches = new Set<number>();
  const run: FoundJobRun = {
    sql,
    job,
    applyUrl,
    fullRead,
    keys,
    targetOwner,
    mirrors,
    incomingFacts,
    otherMatches,
    findKey,
    sameSite,
    jobMatch,
    oldListing,
    match: undefined,
    joinedOtherJobs: false,
    incomingEntry: undefined,
    otherBoard: false,
    held: false,
  };
  resolveFoundIdentity(run);

  const { match, joinedOtherJobs } = run;
  const { incomingSourceDates, initialSourceDates, postedAt } =
    readIncomingDates(job, now);
  const workModes = toWorkModeMask(job.workModes);
  const id = match?.job_id ?? 0;
  const cachedEntry =
    match && cache && !joinedOtherJobs ? cache.entries.get(id) : undefined;
  const existingSighting = cachedEntry && existingSightingStmt.get(id, job.url);

  const posting = {
    ...batch,
    ...run,
    cache,
    id,
    workModes,
    postedAt,
    incomingSourceDates,
    initialSourceDates,
    cachedEntry,
    existingSighting,
  };
  ({ id: posting.id } = insertFoundListing(posting));
  const writes = recordFoundSighting(posting);
  const recorded = { ...posting, ...writes };
  if (match) refreshMatchedListing({ ...recorded, match });
  advanceFoundFactsCache(recorded);
}
