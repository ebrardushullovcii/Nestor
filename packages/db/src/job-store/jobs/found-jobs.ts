import type {
  EmployerPageLocationEvidence,
  FoundJob,
  JobStage,
  SaveFoundJobsResult,
  SourcePostingDate,
} from "@nestor/contracts";
import { toWorkModeMask } from "./job-list";
import {
  descriptionsMateriallyEqual,
  locationsMateriallyEqual,
  normalizeCompactFieldForCompare,
  normalizeListingWhitespace,
  normalizeSyncedEmployerLocation,
  sameListingCardText,
} from "../postings/listing-text-normalize";
import { postingNumberLinks } from "../postings/posting-numbers";
import {
  compatibleRequisitionEmployer,
  requisitionIdsConflict,
  requisitionKeyPrefix,
  requisitionKeyRangeEnd,
} from "../postings/requisition-ids";
import {
  classifyPostingDateSource,
  extractSourcePostingDatesFromJob,
  mergeSourcePostingDates,
  selectAuthoritativePostedAtMs,
} from "../postings/source-posting-dates";
import { joinSavedJobs } from "./same-postings";
import {
  hasSentApplication,
  sentJobIdsForUrl,
  sentThroughPosting,
} from "../sends/sent-postings";
import type { Statements } from "../shared/statements";
import {
  normalizeUrl,
  siteOf,
  sanitizeApplyUrl,
  boardOf,
  hasUniquePostingTarget,
} from "../postings/urls";

import {
  sameEmployer,
  compatibleApplyTargetEmployer,
  roleRangeEnd,
} from "../postings/employer-names";
import {
  sameNavigationUrl,
  type ListingIdentity,
  sendRevealsPosting,
  sameApplyPosting,
  applyPrefix,
  sharedOwners,
  recordApplyTarget,
  sameHostSite,
  employerApplyTarget,
  isEmployerOrAtsListingUrl,
  targetsConflict,
} from "../postings/apply-targets";
import {
  sourceIdsConflict,
  type CachedPostingFacts,
  postingFactsRevision,
  syncPostingFactsCache,
  reserveRows,
  addPostingSourceId,
  addPostingRow,
  postingFacts,
  loadCachedPostingFacts,
  postingFactsForMatch,
} from "./posting-facts";
import {
  compatiblePostings,
  savedRequisitionsConflict,
  samePostingCandidates,
  savedBoardCarriesNumber,
  dropMisreadRequisitionKeys,
} from "./posting-matches";
import { type JobKeys, factsKey, keysOf, type KeyMatch } from "./posting-keys";

const REPOST_MIN_ADVANCE_MS = 7 * 24 * 60 * 60 * 1000;
const REPOST_MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

/**
 * Submitted jobs whose authoritative send URL (from application_details final
 * receipt / review_json or submitted send_outcomes) normalizes to this employer
 * posting target, even when the submitted job stored `apply_url = NULL` and a
 * slightly different title. Earlier intermediate receipts never link a job.
 */
export function findSentJobsByRecordedUrl(
  sql: Statements,
  targetNormUrl: string,
  company: string,
): number[] {
  // employerApplyTarget can only return null or the same normalized URL.
  // Read the employer here because a merge can change it between targets.
  const ids = sentJobIdsForUrl(sql, targetNormUrl);
  if (!ids) return [];
  const uniqueTarget = hasUniquePostingTarget(targetNormUrl);
  const jobLookup = sql("SELECT company FROM jobs WHERE id = ?");
  return [...ids]
    .filter((id) => {
      const job = jobLookup.get(id) as { company: string } | undefined;
      if (!job) return false;
      return (
        uniqueTarget || compatibleApplyTargetEmployer(job.company, company)
      );
    })
    .sort((a, b) => a - b);
}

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

function toMs(iso: string | null): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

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

  for (const job of jobs) {
    const cache = syncPostingFactsCache(sql);
    let joinedOtherJobs = false;
    const applyUrl = sanitizeApplyUrl(job.applyUrl);
    const fullRead = job.facts?.fullListingRead === true ? 1 : 0;
    const keys = keysOf({ ...job, applyUrl });
    // A board's redirect carried by another board names the board's
    // number: it neither finds nor keys the employer's requisition.
    for (const reqId of keys.formOnlyRequisitionIds)
      if (
        applyUrl &&
        savedBoardCarriesNumber(sql, applyUrl, reqId, job.company)
      )
        keys.requisitionIds.delete(reqId);
    let match: KeyMatch | undefined;
    const targetOwner = keys.target
      ? (findKey.get(`url:${keys.target}`) as KeyMatch | undefined)
      : undefined;
    const mirrors = new Map<number, KeyMatch>();
    let incomingEntry: CachedPostingFacts | undefined;
    const incomingFacts = () => {
      if (!incomingEntry) {
        incomingEntry = postingFacts({ ...job, apply_url: applyUrl });
        if (job.sourceJobId?.trim())
          incomingEntry.facts.sourceIds.set(
            job.sourceId,
            new Set([job.sourceJobId.trim().toLowerCase()]),
          );
        for (const reqId of keys.requisitionIds)
          incomingEntry.facts.requisitionIds.add(reqId);
      }
      return incomingEntry.facts;
    };
    const otherMatches = new Set<number>();
    for (const key of keys.strong) {
      const found = findKey.get(key) as
        | (KeyMatch & { company: string })
        | undefined;
      if (!found) continue;
      // A board's repeated number can represent multiple employers.
      if (key.startsWith("id:") && !sameEmployer(found.company, job.company))
        continue;
      if (mirrors.has(found.job_id) || found.job_id === match?.job_id) continue;
      if (keys.target && found.job_id !== targetOwner?.job_id) {
        const { jobUrl, facts } = loadCachedPostingFacts(sql, found.job_id);
        // An earlier cross-board match was provisional. Its new destination
        // can identify a different requisition even before that job is saved.
        if (
          !keys.listingUrls.has(normalizeUrl(jobUrl)) &&
          boardOf(jobUrl) !== boardOf(job.url) &&
          !facts.listings.has(keys.target) &&
          ((targetOwner &&
            savedRequisitionsConflict(sql, found.job_id, targetOwner.job_id)) ||
            (!facts.targets.has(keys.target) &&
              siteOf(jobUrl) === siteOf(`https://${keys.target}`)))
        ) {
          mirrors.set(found.job_id, found);
          continue;
        }
      }
      if (!match) match = found;
      else otherMatches.add(found.job_id);
    }
    // A board can keep its posting number when the employer retitles the
    // posting: an earlier address of it differs only in its title words.
    for (const link of postingNumberLinks(sql, job)) {
      if (mirrors.has(link.jobId) || link.jobId === match?.job_id) continue;
      const found = jobMatch.get(link.jobId) as KeyMatch | undefined;
      if (!found) continue;
      if (!match) match = found;
      else otherMatches.add(link.jobId);
    }
    // Cross-domain exact requisition ID / UUID match for compatible employers
    // (collapses e.g. `linear.app/careers/<uuid>` <-> `jobs.ashbyhq.com/linear/<uuid>`,
    // `vercel.com/careers/<slug>-<id>` <-> `job-boards.greenhouse.io/vercel/jobs/<id>`,
    // `careers.nebius.com/?gh_jid=<id>` <-> `boards.greenhouse.io/nebius/jobs/<id>`).
    if (keys.requisitionIds.size > 0) {
      const incoming = incomingFacts();
      const reqScan = sql(
        `SELECT DISTINCT k.job_id, j.stage, j.found_by, j.company
         FROM job_keys k JOIN jobs j ON j.id = k.job_id
         WHERE k.key >= ? AND k.key < ?
         ORDER BY k.job_id`,
      );
      for (const reqId of keys.requisitionIds) {
        for (const found of reqScan.all(
          requisitionKeyPrefix(reqId),
          requisitionKeyRangeEnd(reqId),
        ) as (KeyMatch & { company: string })[]) {
          if (mirrors.has(found.job_id) || found.job_id === match?.job_id)
            continue;
          if (!compatibleRequisitionEmployer(found.company, job.company, reqId))
            continue;
          const savedFacts = loadCachedPostingFacts(sql, found.job_id).facts;
          if (
            sourceIdsConflict(incoming.sourceIds, savedFacts.sourceIds) ||
            requisitionIdsConflict(incoming, savedFacts)
          )
            continue;
          if (!match) match = found;
          else otherMatches.add(found.job_id);
        }
      }
    }
    if (match) {
      for (const other of otherMatches) {
        if (other === match.job_id) continue;
        const kept = joinSavedJobs(sql, match.job_id, other);
        if (kept !== null) {
          joinedOtherJobs = true;
          match = jobMatch.get(kept) as KeyMatch;
        }
      }
    }
    // A redirect may now tie a known listing to an earlier send or runtime-
    // observed form. Resolve the actual posting before weaker cross-board facts.
    if (keys.target) {
      const target = keys.target;
      const shared = sharedOwners(sql, target);
      const recorded = findSentJobsByRecordedUrl(sql, target, job.company);
      const owners = new Set([
        ...shared,
        ...sentThroughPosting(sql, keys.role, target),
        ...recorded,
      ]);
      if (targetOwner) owners.add(targetOwner.job_id);
      for (const other of owners) {
        if (other === match?.job_id || mirrors.has(other)) continue;
        const saved = sql(
          "SELECT company, title, url, location FROM jobs WHERE id=?",
        ).get(other) as ListingIdentity | undefined;
        if (
          !saved ||
          !sameApplyPosting(
            saved,
            job,
            target,
            !shared.length &&
              recorded.includes(other) &&
              sendRevealsPosting(sql, other, target),
          )
        )
          continue;
        // A board may publish multiple copies of one employer posting.
        // Distinct requisitions on the employer's own listings or distinct
        // same-board IDs on non-unique targets stay separate.
        if (!match && incomingFacts().requisitionIds.size) {
          const savedFacts = loadCachedPostingFacts(sql, other).facts;
          if (requisitionIdsConflict(incomingFacts(), savedFacts)) continue;
        }
        if (
          !match &&
          job.sourceJobId &&
          (!hasUniquePostingTarget(target) ||
            incomingFacts().employerListings.size > 0)
        ) {
          const savedFacts = loadCachedPostingFacts(sql, other).facts;
          if (
            sourceIdsConflict(
              incomingFacts().sourceIds,
              savedFacts.sourceIds,
            ) &&
            (!hasUniquePostingTarget(target) ||
              targetsConflict(
                incomingFacts().employerListings,
                savedFacts.employerListings,
              ))
          )
            continue;
        }
        if (!match) match = jobMatch.get(other) as KeyMatch;
        else {
          const kept = joinSavedJobs(sql, match.job_id, other);
          if (kept !== null) {
            joinedOtherJobs = true;
            match = jobMatch.get(kept) as KeyMatch;
          }
        }
      }
    }
    // Facts and role matches join another board's sighting of the posting.
    // That board's page never rewrites the saved listing's own facts.
    let otherBoard = false;
    if (!match && (keys.facts || keys.role)) {
      const incoming = incomingFacts();
      if (keys.facts) {
        const candidate = findKey.get(keys.facts) as KeyMatch | undefined;
        if (candidate && !sameSite.get(candidate.job_id, keys.site)) {
          const savedFacts = postingFactsForMatch(sql, candidate.job_id);
          // Two sources can share a parent domain. Use the posting and
          // tenant IDs to separate their openings, not the domain alone.
          if (compatiblePostings(incoming, savedFacts)) match = candidate;
        }
      }
      if (!match && keys.role) {
        const candidates = samePostingCandidates(sql, keys.role, incoming);
        if (candidates.length === 1)
          match = jobMatch.get(candidates[0]!) as KeyMatch;
      }
      otherBoard = Boolean(match);
    }

    // A job with a sent application keeps the employer, role and posting it
    // was applied to. Only its own listing's read rewrites them; any other
    // listing of it adds its sighting.
    const storedListingRow = match
      ? (oldListing.get(match.job_id) as {
          url: string;
          apply_url: string | null;
        })
      : undefined;
    const held =
      match !== undefined &&
      storedListingRow !== undefined &&
      hasSentApplication(sql, match.job_id) &&
      normalizeUrl(storedListingRow.url) !== normalizeUrl(job.url);
    if (held) otherBoard = true;
    // Even after a strong-key match (such as a repeat sighting of an
    // aggregator URL already linked to a canonical ATS job), treat an
    // incoming sighting from a different board as otherBoard unless it owns
    // the saved listing URL/alias or upgrades an aggregator row whose
    // apply_url already points at this employer board.
    if (match && storedListingRow && !otherBoard) {
      const normalizedStoredUrl = normalizeUrl(storedListingRow.url);
      const normalizedIncomingUrl = normalizeUrl(job.url);
      const ownUrlMatch =
        normalizedStoredUrl === normalizedIncomingUrl ||
        keys.listingUrls.has(normalizedStoredUrl) ||
        Boolean(
          sql("SELECT 1 FROM job_keys WHERE job_id=? AND key=?").get(
            match.job_id,
            `alias:${normalizedIncomingUrl}`,
          ),
        );
      const upgradingFromAggregatorApplyTarget =
        storedListingRow.apply_url !== null &&
        (normalizeUrl(storedListingRow.apply_url) === normalizedIncomingUrl ||
          (boardOf(storedListingRow.url) !==
            boardOf(storedListingRow.apply_url) &&
            boardOf(storedListingRow.apply_url) === boardOf(job.url)));
      if (
        !ownUrlMatch &&
        !upgradingFromAggregatorApplyTarget &&
        boardOf(storedListingRow.url) !== boardOf(job.url)
      ) {
        otherBoard = true;
      }
    }

    const incomingSourceDates = extractSourcePostingDatesFromJob({
      url: job.url,
      company: job.company,
      sourceId: job.sourceId,
      sourceLabel: job.sourceLabel,
      postedAt: job.postedAt,
      facts: job.facts,
      isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
    });
    const initialSourceDates = incomingSourceDates.length
      ? mergeSourcePostingDates({
          existing: [],
          incoming: incomingSourceDates,
          normalizeUrl,
          now,
          repostMinAdvanceMs: REPOST_MIN_ADVANCE_MS,
          repostMaxFutureSkewMs: REPOST_MAX_FUTURE_SKEW_MS,
        })
      : [];
    const postedAt = initialSourceDates.length
      ? selectAuthoritativePostedAtMs(initialSourceDates)
      : toMs(job.postedAt);
    const workModes = toWorkModeMask(job.workModes);
    let id = match?.job_id ?? 0;
    const cachedEntry =
      match && cache && !joinedOtherJobs ? cache.entries.get(id) : undefined;
    const existingSighting =
      cachedEntry && existingSightingStmt.get(id, job.url);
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
    if (match) {
      const existingRecord = sql(
        `SELECT j.title, j.company, j.location, j.work_modes, j.salary_text,
                j.apply_url, j.posted_at, j.url, j.source_label,
                d.description, d.summary, d.seniority, d.employment_type,
                d.salary_min, d.salary_max, d.salary_currency, d.facts_json
         FROM jobs j
         JOIN job_details d ON d.job_id = j.id
         WHERE j.id = ?`,
      ).get(id) as
        | {
            title: string;
            company: string;
            location: string;
            work_modes: number;
            salary_text: string | null;
            apply_url: string | null;
            posted_at: number;
            url: string;
            source_label: string;
            description: string;
            summary: string | null;
            seniority: string | null;
            employment_type: string | null;
            salary_min: number | null;
            salary_max: number | null;
            salary_currency: string | null;
            facts_json: string;
          }
        | undefined;
      let existingFacts: Record<string, unknown> = {};
      if (existingRecord?.facts_json) {
        try {
          const parsed: unknown = JSON.parse(existingRecord.facts_json);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            existingFacts = parsed as Record<string, unknown>;
          }
        } catch {
          existingFacts = {};
        }
      }
      const existingFullRead = existingFacts.fullListingRead === true ? 1 : 0;
      const sameCanonicalApplyUrl =
        existingRecord !== undefined &&
        ((existingRecord.apply_url === null && applyUrl === null) ||
          (existingRecord.apply_url !== null &&
            applyUrl !== null &&
            sameNavigationUrl(existingRecord.apply_url, applyUrl)));
      const existingStoredSourceDates: SourcePostingDate[] = Array.isArray(
        existingFacts.sourcePostingDates,
      )
        ? (existingFacts.sourcePostingDates as SourcePostingDate[])
        : [];
      const existingBaselineDates: SourcePostingDate[] =
        existingStoredSourceDates.length > 0
          ? existingStoredSourceDates
          : existingRecord
            ? extractSourcePostingDatesFromJob({
                url: existingRecord.url,
                company: existingRecord.company,
                sourceId: existingRecord.source_label,
                sourceLabel: existingRecord.source_label,
                postedAt:
                  existingRecord.posted_at > 0
                    ? new Date(existingRecord.posted_at).toISOString()
                    : null,
                facts: {
                  atsProvider:
                    typeof existingFacts.atsProvider === "string"
                      ? existingFacts.atsProvider
                      : null,
                  employerPosting:
                    existingFacts.employerPosting &&
                    typeof existingFacts.employerPosting === "object"
                      ? (existingFacts.employerPosting as {
                          pageUrl: string;
                          postedAt?: string;
                        })
                      : undefined,
                },
                isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
              })
            : [];
      const mergedSourceDates =
        incomingSourceDates.length > 0 || existingBaselineDates.length > 0
          ? mergeSourcePostingDates({
              existing: existingBaselineDates,
              incoming: incomingSourceDates,
              normalizeUrl,
              now,
              repostMinAdvanceMs: REPOST_MIN_ADVANCE_MS,
              repostMaxFutureSkewMs: REPOST_MAX_FUTURE_SKEW_MS,
            })
          : [];
      const authoritativePostedAt = mergedSourceDates.length
        ? selectAuthoritativePostedAtMs(mergedSourceDates)
        : postedAt;
      // Employer ATS dates strictly beat board dates regardless of ingest order,
      // while same-source refreshes still respect the multi-week repost guard.
      const sourceDateUpgradesPostedAt =
        existingRecord !== undefined &&
        authoritativePostedAt > 0 &&
        authoritativePostedAt !== existingRecord.posted_at &&
        (existingRecord.posted_at === 0 ||
          mergedSourceDates.some(
            (entry) =>
              entry.sourceKind === "employer_ats" &&
              Date.parse(entry.postedAt) === authoritativePostedAt,
          ) ||
          (classifyPostingDateSource({
            url: existingRecord.url,
            company: existingRecord.company,
            atsProvider:
              typeof existingFacts.atsProvider === "string"
                ? existingFacts.atsProvider
                : null,
            isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
          }) === "board" &&
            mergedSourceDates.some(
              (entry) =>
                entry.sourceKind === "employer_direct" &&
                Date.parse(entry.postedAt) === authoritativePostedAt,
            )));
      // Advance posted_at on genuine multi-week same-board reposts while ignoring
      // ±1–2 day relative-age clock jitter ("9 days ago" shifting by minutes/hours).
      const verifiedRepostDateUpdate =
        !otherBoard &&
        fullRead === 1 &&
        existingRecord !== undefined &&
        existingRecord.posted_at > 0 &&
        postedAt > existingRecord.posted_at + REPOST_MIN_ADVANCE_MS &&
        postedAt <= now + REPOST_MAX_FUTURE_SKEW_MS;
      // The display can carry the employer's own label. A board read updates
      // its separate evidence without replacing that label.
      const employerLocation =
        job.facts?.employerPageLocation ??
        (existingFacts.employerPageLocation as
          | EmployerPageLocationEvidence
          | undefined);
      const displayLocation = employerLocation
        ? (normalizeSyncedEmployerLocation(employerLocation) ??
          (job.facts?.listingLocation || job.location))
        : job.location;
      const repeatFullReadCoreUnchanged =
        Boolean(fullRead && !otherBoard && existingFullRead === 1) &&
        existingRecord !== undefined &&
        normalizeListingWhitespace(job.title) ===
          normalizeListingWhitespace(existingRecord.title) &&
        normalizeListingWhitespace(job.company) ===
          normalizeListingWhitespace(existingRecord.company) &&
        (existingRecord.location === displayLocation ||
          locationsMateriallyEqual(existingRecord.location, displayLocation)) &&
        sameCanonicalApplyUrl &&
        descriptionsMateriallyEqual(
          existingRecord.description,
          job.description,
        );

      // Another board's sighting must not overwrite or backfill an already-complete
      // saved listing's own fields (and spuriously fire fit triggers).
      const preserveOwnFacts = held || (otherBoard && existingFullRead === 1);
      const cardText = job.facts?.listingCardText;
      const cardChanged =
        !preserveOwnFacts &&
        cardText !== undefined &&
        cardText !== existingFacts.listingCardText &&
        !sameListingCardText(
          typeof existingFacts.listingCardText === "string"
            ? existingFacts.listingCardText
            : "",
          cardText,
          repeatFullReadCoreUnchanged,
        );
      // A complete card snapshot includes an explicit empty string when
      // nothing remains. A partial read or a body-only refresh is a patch.
      const cardSnapshot = Boolean(fullRead && cardText !== undefined);
      const listingLocation =
        job.facts?.listingLocation ||
        (cardSnapshot && employerLocation ? job.location : undefined);
      const locationChanged =
        !preserveOwnFacts &&
        (cardSnapshot || listingLocation !== undefined) &&
        listingLocation !== existingFacts.listingLocation &&
        !(
          typeof existingFacts.listingLocation === "string" &&
          listingLocation &&
          locationsMateriallyEqual(
            existingFacts.listingLocation,
            listingLocation,
          )
        );
      const posting =
        fullRead && !preserveOwnFacts ? job.facts?.employerPosting : undefined;
      const postingChanged =
        posting !== undefined &&
        JSON.stringify(posting) !==
          JSON.stringify(existingFacts.employerPosting);
      let locationEvidenceChanged =
        cardChanged || locationChanged || postingChanged;
      let effectiveSalaryText = job.salaryText;
      let effectiveApplyUrl = applyUrl;
      let effectiveWorkModes = workModes;
      if (fullRead && !otherBoard) {
        const previous = oldListing.get(id) as {
          url: string;
          apply_url: string | null;
        };
        if (
          previous.apply_url &&
          normalizeUrl(previous.apply_url) !== normalizeUrl(applyUrl ?? job.url)
        ) {
          // An obsolete application link must not keep binding other postings
          // to this row after its own page corrected it.
          const previousTarget = normalizeUrl(previous.apply_url);
          const obsoleteKey = `url:${previousTarget}`;
          const prefix = applyPrefix(previousTarget);
          sql(
            "DELETE FROM job_keys WHERE job_id=? AND key >= ? AND key < ?",
          ).run(id, prefix, roleRangeEnd(prefix));
          sql(
            "UPDATE job_sightings SET apply_url=NULL WHERE job_id=? AND apply_url=? AND url<>?",
          ).run(id, previous.apply_url, job.url);
          if (
            obsoleteKey !== `url:${normalizeUrl(previous.url)}` &&
            obsoleteKey !== `url:${normalizeUrl(job.url)}` &&
            !keys.listingUrls.has(normalizeUrl(previous.apply_url))
          )
            sql("DELETE FROM job_keys WHERE job_id=? AND key=?").run(
              id,
              obsoleteKey,
            );
        }
        const nextTitle =
          repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.title
            : job.title;
        const nextCompany =
          repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.company
            : job.company;
        const nextLocation =
          repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.location
            : displayLocation;
        // An exact card read owns the current modes, including a withdrawn
        // last mode. Unbound legacy refreshes can omit this field's evidence.
        effectiveWorkModes =
          repeatFullReadCoreUnchanged &&
          existingRecord &&
          !job.listingCardEvidence &&
          !locationEvidenceChanged &&
          !workModes
            ? existingRecord.work_modes
            : workModes;
        locationEvidenceChanged ||=
          nextLocation !== existingRecord?.location ||
          effectiveWorkModes !== existingRecord?.work_modes;
        effectiveSalaryText =
          repeatFullReadCoreUnchanged && existingRecord
            ? job.salaryText !== null &&
              normalizeCompactFieldForCompare(job.salaryText) !==
                normalizeCompactFieldForCompare(
                  existingRecord.salary_text ?? "",
                )
              ? job.salaryText
              : existingRecord.salary_text
            : job.salaryText;
        effectiveApplyUrl =
          repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.apply_url
            : applyUrl;

        const rowChanged =
          !existingRecord ||
          nextTitle !== existingRecord.title ||
          nextCompany !== existingRecord.company ||
          nextLocation !== existingRecord.location ||
          effectiveWorkModes !== existingRecord.work_modes ||
          effectiveSalaryText !== existingRecord.salary_text ||
          effectiveApplyUrl !== existingRecord.apply_url;
        if (rowChanged) {
          rebindListing.run(
            nextTitle,
            nextCompany,
            nextLocation,
            effectiveWorkModes,
            effectiveSalaryText,
            effectiveApplyUrl,
            id,
          );
        }
        sql(
          "DELETE FROM job_keys WHERE job_id=? AND key LIKE 'facts:%' AND key IS NOT ?",
        ).run(id, keys.facts);
      }
      // The employer's form replaces a board's own link the job had.
      const stored = oldListing.get(id) as {
        url: string;
        apply_url: string | null;
      };
      const upgradeApplyUrlFromOtherBoard =
        keys.target !== null &&
        employerApplyTarget(stored.url, stored.apply_url) === null;
      const nextSourceCount =
        cachedEntry && postingFactsRevision(sql)?.writes === expectedWrites
          ? cachedEntry.sites.size +
            (existingSighting || cachedEntry.sites.has(keys.site) ? 0 : 1)
          : null;
      const updatePostedAt =
        sourceDateUpgradesPostedAt ||
        (!preserveOwnFacts && verifiedRepostDateUpdate);
      const nextPostedAt = sourceDateUpgradesPostedAt
        ? authoritativePostedAt
        : postedAt;
      (nextSourceCount === null ? recountSources : knownSources).run(
        now,
        searchId,
        preserveOwnFacts ? null : effectiveSalaryText,
        updatePostedAt ? 1 : 0,
        nextPostedAt,
        upgradeApplyUrlFromOtherBoard ? 1 : 0,
        upgradeApplyUrlFromOtherBoard ? effectiveApplyUrl : null,
        preserveOwnFacts
          ? upgradeApplyUrlFromOtherBoard
            ? effectiveApplyUrl
            : null
          : effectiveApplyUrl,
        preserveOwnFacts ? 0 : effectiveWorkModes,
        nextSourceCount ?? id,
        id,
      );
      const replaces = preserveOwnFacts ? 0 : fullRead;
      const rawFactsPatch: Record<string, unknown> = replaces
        ? { ...job.facts }
        : fullRead && job.facts?.applyLinkFollowedUrl !== undefined
          ? { applyLinkFollowedUrl: job.facts.applyLinkFollowedUrl }
          : {};
      // Preserve labeled per-source dates across boards regardless of ingest order.
      if (mergedSourceDates.length > 0 && incomingSourceDates.length > 0) {
        rawFactsPatch.sourcePostingDates = mergedSourceDates;
      }
      // Preserve typed employer ATS availability / redirect observations even when
      // a mirror sighting arrives after the primary read. Conversely, a fresh
      // live employer posting snapshot, a changed apply target URL, or a fresh
      // open read of an employer/ATS listing clears stale 404 or redirect
      // observations from earlier reads.
      const applyTargetChanged =
        !preserveOwnFacts &&
        !job.hiddenReason &&
        Boolean(existingRecord?.apply_url) &&
        Boolean(effectiveApplyUrl) &&
        !sameNavigationUrl(existingRecord!.apply_url!, effectiveApplyUrl!);
      const freshOpenEmployerRead =
        !preserveOwnFacts &&
        fullRead === 1 &&
        !job.hiddenReason &&
        isEmployerOrAtsListingUrl(job.url, job.company);
      const clearsStaleAvailability =
        Boolean(job.facts?.employerPosting) ||
        applyTargetChanged ||
        freshOpenEmployerRead;
      if (job.facts?.atsAvailabilityEvidence) {
        rawFactsPatch.atsAvailabilityEvidence =
          job.facts.atsAvailabilityEvidence;
      } else if (
        clearsStaleAvailability &&
        existingFacts.atsAvailabilityEvidence !== undefined
      ) {
        rawFactsPatch.atsAvailabilityEvidence = null;
      }
      if (job.facts?.applyLinkRedirectEvidence) {
        rawFactsPatch.applyLinkRedirectEvidence =
          job.facts.applyLinkRedirectEvidence;
      } else if (
        clearsStaleAvailability &&
        existingFacts.applyLinkRedirectEvidence !== undefined
      ) {
        rawFactsPatch.applyLinkRedirectEvidence = null;
      }
      // A later card can carry an age even without another full body read.
      // Merge it independently, leaving the detail page's dated quote intact.
      if (!preserveOwnFacts && job.facts?.postingDateEvidence)
        rawFactsPatch.postingDateEvidence = job.facts.postingDateEvidence;
      if (existingRecord) {
        if (
          typeof existingFacts.applyLinkFollowedUrl === "string" &&
          typeof rawFactsPatch.applyLinkFollowedUrl === "string" &&
          sameNavigationUrl(
            existingFacts.applyLinkFollowedUrl,
            rawFactsPatch.applyLinkFollowedUrl,
          )
        ) {
          delete rawFactsPatch.applyLinkFollowedUrl;
        }
        if (cardChanged) rawFactsPatch.listingCardText = cardText;
        else delete rawFactsPatch.listingCardText;
        if (locationChanged)
          rawFactsPatch.listingLocation = listingLocation ?? null;
        else delete rawFactsPatch.listingLocation;
      }
      // Each successful read is a complete employer snapshot. A merge patch
      // would retain an office or a custom field removed by the employer.
      delete rawFactsPatch.employerPosting;
      const effectiveFactsPatch = Object.fromEntries(
        Object.entries(rawFactsPatch).filter(
          ([key, value]) =>
            JSON.stringify(existingFacts[key]) !== JSON.stringify(value),
        ),
      );
      const hasFactsPatch = Object.keys(effectiveFactsPatch).length > 0;

      const nextDescription =
        preserveOwnFacts && existingRecord && existingFullRead === 1
          ? existingRecord.description
          : repeatFullReadCoreUnchanged && existingRecord
            ? existingRecord.description
            : job.description;
      const nextSummary = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? existingRecord.summary !== null
            ? existingRecord.summary
            : job.summary
          : job.summary;
      const nextSeniority = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? job.seniority !== null &&
            normalizeCompactFieldForCompare(job.seniority) !==
              normalizeCompactFieldForCompare(existingRecord.seniority ?? "")
            ? job.seniority
            : existingRecord.seniority
          : job.seniority;
      const nextEmploymentType = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? job.employmentType !== null &&
            normalizeCompactFieldForCompare(job.employmentType) !==
              normalizeCompactFieldForCompare(
                existingRecord.employment_type ?? "",
              )
            ? job.employmentType
            : existingRecord.employment_type
          : job.employmentType;
      const nextSalaryMin = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? (job.salaryMin ?? existingRecord.salary_min)
          : job.salaryMin;
      const nextSalaryMax = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? (job.salaryMax ?? existingRecord.salary_max)
          : job.salaryMax;
      const nextSalaryCurrency = preserveOwnFacts
        ? null
        : repeatFullReadCoreUnchanged && existingRecord
          ? (job.salaryCurrency ?? existingRecord.salary_currency)
          : job.salaryCurrency;

      const detailsChanged = preserveOwnFacts
        ? hasFactsPatch
        : !repeatFullReadCoreUnchanged ||
          postingChanged ||
          !existingRecord ||
          nextDescription !== existingRecord.description ||
          hasFactsPatch ||
          nextSummary !== existingRecord.summary ||
          nextSeniority !== existingRecord.seniority ||
          nextEmploymentType !== existingRecord.employment_type ||
          nextSalaryMin !== existingRecord.salary_min ||
          nextSalaryMax !== existingRecord.salary_max ||
          nextSalaryCurrency !== existingRecord.salary_currency;
      if (detailsChanged) {
        const patch = hasFactsPatch
          ? JSON.stringify(effectiveFactsPatch)
          : "{}";
        refreshDetails.run(
          replaces,
          nextDescription,
          nextDescription,
          nextDescription,
          hasFactsPatch || postingChanged ? 1 : 0,
          postingChanged ? 1 : 0,
          postingChanged ? JSON.stringify(posting) : null,
          patch,
          ...[
            nextSummary,
            nextSeniority,
            nextEmploymentType,
            nextSalaryMin,
            nextSalaryMax,
            nextSalaryCurrency,
          ].flatMap((value) => [replaces, value, value]),
          id,
        );
      }
      // Stage and application locks clear fit_stale. Keep the pending edit
      // through those locks until setFit records a replacement judgment.
      if (locationEvidenceChanged)
        sql(
          "UPDATE jobs SET location_fit_pending=1 WHERE id=? AND location_fit_pending=0",
        ).run(id);
      merged.add(id);
      if (searchId === null || match.found_by !== searchId)
        alreadySaved.add(id);
      mergedStages.add(match.stage);
    }

    // Only advance through the inserts we can reproduce exactly. A changed
    // application link, a rebind, a join or an extra trigger write forces a
    // reload on the next read. The revision rolls back with the transaction.
    if (!cache || mirrors.size || (match && !cachedEntry)) continue;
    const next = postingFactsRevision(sql);
    if (!next || next.writes !== expectedWrites) continue;
    cache.revision = next;
    if (!reserveRows(cache, insertedRows)) continue;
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
        continue;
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
