import type { StatementSync, SQLOutputValue } from "node:sqlite";
import type { FoundJob, JobStage, SourcePostingDate } from "@nestor/contracts";
import { requisitionKeyPrefix } from "../../postings/requisition-ids";
import type { Statements } from "../../shared/statements";
import { normalizeUrl } from "../../postings/urls";
import {
  recordApplyTarget,
  sameHostSite,
  isEmployerOrAtsListingUrl,
} from "../../postings/apply-targets";
import {
  type CachedPostingFacts,
  postingFactsRevision,
  type syncPostingFactsCache,
  reserveRows,
  addPostingSourceId,
  addPostingRow,
  postingFacts,
} from "../duplicates/posting-facts";
import { dropMisreadRequisitionKeys } from "../duplicates/posting-matches";
import { type JobKeys, factsKey, type KeyMatch } from "../duplicates/posting-keys";

// Only the mirror's listing evidence changes owner. A move, fit, resume,
// application or send belongs to the job on which it was recorded.
function moveMirror(sql: Statements, from: number, to: number, keys: JobKeys) {
  const moveKey = sql("UPDATE job_keys SET job_id=? WHERE job_id=? AND key=?");
  for (const key of keys.strong) moveKey.run(to, from, key);
  const original = sql(
    "SELECT title, company, location FROM jobs WHERE id=?",
  ).get(from) as Pick<FoundJob, "title" | "company" | "location">;
  if (keys.facts && keys.facts !== factsKey(original))
    moveKey.run(to, from, keys.facts);
  for (const url of keys.listingUrls) {
    moveKey.run(to, from, `alias:${url}`);
    sql(
      "UPDATE listing_card_evidence SET job_id=? WHERE job_id=? AND url=?",
    ).run(to, from, url);
  }
  const rows = sql("SELECT url FROM job_sightings WHERE job_id=?").all(
    from,
  ) as {
    url: string;
  }[];
  for (const { url } of rows) {
    if (!keys.listingUrls.has(normalizeUrl(url))) continue;
    sql(
      "UPDATE OR IGNORE job_sightings SET job_id=? WHERE job_id=? AND url=?",
    ).run(to, from, url);
    sql("DELETE FROM job_sightings WHERE job_id=? AND url=?").run(from, url);
  }
  sql(
    "UPDATE jobs SET source_count=(SELECT count(DISTINCT site) FROM job_sightings WHERE job_id=?) WHERE id=?",
  ).run(from, from);
}

export function advanceFoundFactsCache(input: {
  cache: ReturnType<typeof syncPostingFactsCache>;
  mirrors: Map<number, KeyMatch>;
  match: KeyMatch | undefined;
  cachedEntry: CachedPostingFacts | undefined;
  sql: Statements;
  expectedWrites: number | undefined;
  insertedRows: number;
  incomingEntry: CachedPostingFacts | undefined;
  job: FoundJob;
  applyUrl: string | null;
  id: number;
  existingSighting: Record<string, SQLOutputValue> | undefined;
  keys: JobKeys;
  addedKey: string | undefined;
  addedReqKeys: string[];
}) {
  const {
    cache,
    mirrors,
    match,
    cachedEntry,
    sql,
    expectedWrites,
    insertedRows,
    incomingEntry,
    job,
    applyUrl,
    id,
    existingSighting,
    keys,
    addedKey,
    addedReqKeys,
  } = input;
  // Only advance through the inserts we can reproduce exactly. A changed
  // application link, a rebind, a join or an extra trigger write forces a
  // reload on the next read. The revision rolls back with the transaction.
  if (!cache || mirrors.size || (match && !cachedEntry)) return;
  const next = postingFactsRevision(sql);
  if (!next || next.writes !== expectedWrites) return;
  cache.revision = next;
  if (!reserveRows(cache, insertedRows)) return;
  const entry =
    cachedEntry ??
    incomingEntry ??
    postingFacts({ ...job, apply_url: applyUrl });
  if (!match) {
    // An id key can have been ignored because another employer owns it.
    entry.facts.sourceIds.clear();
    cache.entries.set(id, entry);
  } else if (!existingSighting) {
    // A board listing turns the links on its site into its redirects.
    if (
      !isEmployerOrAtsListingUrl(job.url, job.company) &&
      [...entry.facts.targets].some((target) =>
        sameHostSite(job.url, `https://${target}`),
      )
    ) {
      cache.entries.delete(id);
      return;
    }
    addPostingRow(entry.facts, entry.companyTokens, {
      url: job.url,
      apply_url: applyUrl,
    });
  }
  if (!existingSighting) entry.sites.add(keys.site);
  if (addedKey) addPostingSourceId(entry.facts.sourceIds, addedKey);
  for (const reqId of addedReqKeys) entry.facts.requisitionIds.add(reqId);
}

export function recordFoundSighting(input: {
  ids: number[];
  id: number;
  mirrors: Map<number, KeyMatch>;
  sql: Statements;
  keys: JobKeys;
  mergedStages: Set<JobStage>;
  addSighting: StatementSync;
  job: FoundJob;
  applyUrl: string | null;
  now: number;
  fullRead: 1 | 0;
  addKey: StatementSync;
  match: KeyMatch | undefined;
  existingSighting: Record<string, SQLOutputValue> | undefined;
  cache: ReturnType<typeof syncPostingFactsCache>;
  otherBoard: boolean;
}) {
  const {
    ids,
    id,
    mirrors,
    sql,
    keys,
    mergedStages,
    addSighting,
    job,
    applyUrl,
    now,
    fullRead,
    addKey,
    match,
    existingSighting,
    cache,
    otherBoard,
  } = input;
  ids.push(id);
  for (const previous of mirrors.values()) {
    if (previous.job_id === id) continue;
    moveMirror(sql, previous.job_id, id, keys);
    mergedStages.add(previous.stage);
  }
  addSighting.run(
    id,
    job.url,
    keys.site,
    job.sourceId,
    job.sourceLabel,
    applyUrl,
    now,
    fullRead,
  );
  let addedKey: string | undefined;
  const addedReqKeys: string[] = [];
  for (const key of keys.strong) {
    const inserted = addKey.run(key, id);
    if (inserted.changes > 0 && key.startsWith("id:")) addedKey = key;
  }
  for (const reqId of keys.requisitionIds) {
    const reqKey = `${requisitionKeyPrefix(reqId)}${id}`;
    const inserted = addKey.run(reqKey, id);
    if (inserted.changes > 0) addedReqKeys.push(reqId);
  }
  // This listing can show that a link the job already had is its board's
  // redirect. Any key that drops forces the facts cache to reload.
  if (match) dropMisreadRequisitionKeys(sql, id);
  const insertedRows =
    Number(!match) +
    Number(!existingSighting) +
    Number(addedKey !== undefined) +
    addedReqKeys.length;
  const expectedWrites = cache && cache.revision.writes + insertedRows;
  if (keys.target) recordApplyTarget(sql, keys.target, id);
  // Record proven URL aliases (e.g. a listing card URL that redirected to a
  // new canonical URL, or an intentionally collapsed same-board repost) so
  // startup untangling keeps both sightings tied.
  if (keys.listingUrls.size > 1)
    for (const url of keys.listingUrls) addKey.run(`alias:${url}`, id);
  if (keys.facts) addKey.run(keys.facts, id);
  if (keys.role && (!match || !otherBoard)) {
    // Its own page names the role now; another board's wording joins it
    // only through that board's sighting.
    if (match && fullRead)
      sql(
        "DELETE FROM job_keys WHERE job_id=? AND key >= 'role:' AND key < 'role;'",
      ).run(id);
    addKey.run(`${keys.role}${id}`, id);
  }

  return { addedKey, addedReqKeys, insertedRows, expectedWrites };
}

export function insertFoundListing(input: {
  match: KeyMatch | undefined;
  initialSourceDates: SourcePostingDate[];
  job: FoundJob;
  id: number;
  insertJob: StatementSync;
  now: number;
  workModes: number;
  postedAt: number;
  searchId: string | null;
  applyUrl: string | null;
  insertDetails: StatementSync;
  sql: Statements;
  hidden: number[];
  added: number[];
}) {
  const {
    match,
    initialSourceDates,
    job,
    insertJob,
    now,
    workModes,
    postedAt,
    searchId,
    applyUrl,
    insertDetails,
    sql,
    hidden,
    added,
  } = input;
  let { id } = input;
  if (!match) {
    const insertFacts = initialSourceDates.length
      ? { ...(job.facts ?? {}), sourcePostingDates: initialSourceDates }
      : (job.facts ?? {});
    id = Number(
      insertJob.run(
        job.hiddenReason ? "hidden" : "found",
        now,
        job.hiddenReason?.trim() || null,
        job.title,
        job.company,
        job.location,
        workModes,
        job.salaryText,
        postedAt,
        now,
        now,
        searchId,
        job.sourceLabel,
        job.url,
        applyUrl,
      ).lastInsertRowid,
    );
    insertDetails.run(
      id,
      job.description,
      job.summary,
      job.seniority,
      job.employmentType,
      job.salaryMin,
      job.salaryMax,
      job.salaryCurrency,
      JSON.stringify(insertFacts),
    );
    if (job.hiddenReason)
      sql("UPDATE jobs SET hide_owner=? WHERE id=?").run(
        job.hideOwner ?? "person",
        id,
      );
    if (job.hiddenReason) hidden.push(id);
    else added.push(id);
  }

  return { id };
}
