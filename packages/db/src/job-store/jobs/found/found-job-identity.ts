import type { StatementSync } from "node:sqlite";
import type { FoundJob } from "@nestor/contracts";
import { postingNumberLinks } from "../../postings/posting-numbers";
import {
  compatibleRequisitionEmployer,
  requisitionIdsConflict,
  requisitionKeyPrefix,
  requisitionKeyRangeEnd,
} from "../../postings/requisition-ids";
import {
  hasSentApplication,
  sentJobIdsForUrl,
  sentThroughPosting,
} from "../../sends/ledger/sent-postings";
import type { Statements } from "../../shared/statements";
import {
  normalizeUrl,
  siteOf,
  boardOf,
  hasUniquePostingTarget,
} from "../../postings/urls";
import {
  sameEmployer,
  compatibleApplyTargetEmployer,
} from "../../postings/employer-names";
import {
  type ListingIdentity,
  sendRevealsPosting,
  sameApplyPosting,
  sharedOwners,
  targetsConflict,
} from "../../postings/apply-targets";
import {
  sourceIdsConflict,
  type PostingFacts,
  type CachedPostingFacts,
  loadCachedPostingFacts,
  postingFactsForMatch,
} from "../duplicates/posting-facts";
import {
  compatiblePostings,
  savedRequisitionsConflict,
  samePostingCandidates,
} from "../duplicates/posting-matches";
import type { JobKeys, KeyMatch } from "../duplicates/posting-keys";
import { joinSavedJobs } from "../duplicates/same-posting-pair";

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

function readListingOwnership(input: {
  match: KeyMatch | undefined;
  oldListing: StatementSync;
  sql: Statements;
  job: FoundJob;
  otherBoard: boolean;
  keys: JobKeys;
}) {
  const { match, oldListing, sql, job, keys } = input;
  let { otherBoard } = input;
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

  return { held, otherBoard };
}

function matchListingFacts(input: {
  match: KeyMatch | undefined;
  keys: JobKeys;
  incomingFacts: () => PostingFacts;
  findKey: StatementSync;
  sameSite: StatementSync;
  sql: Statements;
  jobMatch: StatementSync;
}) {
  const { keys, incomingFacts, findKey, sameSite, sql, jobMatch } = input;
  let { match } = input;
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

  return { otherBoard, match };
}

function conflictsWithApplyTarget(input: {
  match: KeyMatch | undefined;
  incomingFacts: () => PostingFacts;
  sql: Statements;
  other: number;
  job: FoundJob;
  target: string;
}) {
  const { match, incomingFacts, sql, other, job, target } = input;
  // A board may publish multiple copies of one employer posting.
  // Distinct requisitions on the employer's own listings or distinct
  // same-board IDs on non-unique targets stay separate.
  if (!match && incomingFacts().requisitionIds.size) {
    const savedFacts = loadCachedPostingFacts(sql, other).facts;
    if (requisitionIdsConflict(incomingFacts(), savedFacts)) return true;
  }
  if (
    !match &&
    job.sourceJobId &&
    (!hasUniquePostingTarget(target) ||
      incomingFacts().employerListings.size > 0)
  ) {
    const savedFacts = loadCachedPostingFacts(sql, other).facts;
    if (
      sourceIdsConflict(incomingFacts().sourceIds, savedFacts.sourceIds) &&
      (!hasUniquePostingTarget(target) ||
        targetsConflict(
          incomingFacts().employerListings,
          savedFacts.employerListings,
        ))
    )
      return true;
  }

  return false;
}

function matchApplyTarget(input: {
  keys: JobKeys;
  sql: Statements;
  job: FoundJob;
  targetOwner: KeyMatch | undefined;
  match: KeyMatch | undefined;
  mirrors: Map<number, KeyMatch>;
  incomingFacts: () => PostingFacts;
  jobMatch: StatementSync;
  joinedOtherJobs: boolean;
}) {
  const { keys, sql, job, targetOwner, mirrors, incomingFacts, jobMatch } =
    input;
  let { match, joinedOtherJobs } = input;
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
      if (
        conflictsWithApplyTarget({
          match,
          incomingFacts,
          sql,
          other,
          job,
          target,
        })
      )
        continue;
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

  return { match, joinedOtherJobs };
}

function joinMatchingJobs(input: {
  match: KeyMatch | undefined;
  otherMatches: Set<number>;
  sql: Statements;
  joinedOtherJobs: boolean;
  jobMatch: StatementSync;
}) {
  const { otherMatches, sql, jobMatch } = input;
  let { match, joinedOtherJobs } = input;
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

  return { match, joinedOtherJobs };
}

function matchRequisitions(input: {
  keys: JobKeys;
  incomingFacts: () => PostingFacts;
  sql: Statements;
  mirrors: Map<number, KeyMatch>;
  match: KeyMatch | undefined;
  job: FoundJob;
  otherMatches: Set<number>;
}) {
  const { keys, incomingFacts, sql, mirrors, job, otherMatches } = input;
  let { match } = input;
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

  return { match };
}

function matchPostingNumbers(input: {
  sql: Statements;
  job: FoundJob;
  mirrors: Map<number, KeyMatch>;
  match: KeyMatch | undefined;
  jobMatch: StatementSync;
  otherMatches: Set<number>;
}) {
  const { sql, job, mirrors, jobMatch, otherMatches } = input;
  let { match } = input;
  // A board can keep its posting number when the employer retitles the
  // posting: an earlier address of it differs only in its title words.
  for (const link of postingNumberLinks(sql, job)) {
    if (mirrors.has(link.jobId) || link.jobId === match?.job_id) continue;
    const found = jobMatch.get(link.jobId) as KeyMatch | undefined;
    if (!found) continue;
    if (!match) match = found;
    else otherMatches.add(link.jobId);
  }

  return { match };
}

function matchStrongKeys(input: {
  keys: JobKeys;
  findKey: StatementSync;
  job: FoundJob;
  mirrors: Map<number, KeyMatch>;
  match: KeyMatch | undefined;
  targetOwner: KeyMatch | undefined;
  sql: Statements;
  otherMatches: Set<number>;
}) {
  const { keys, findKey, job, mirrors, targetOwner, sql, otherMatches } = input;
  let { match } = input;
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

  return { match };
}
export interface FoundJobRun {
  sql: Statements;
  job: FoundJob;
  applyUrl: string | null;
  fullRead: 0 | 1;
  keys: JobKeys;
  targetOwner: KeyMatch | undefined;
  mirrors: Map<number, KeyMatch>;
  incomingFacts: () => PostingFacts;
  otherMatches: Set<number>;
  findKey: StatementSync;
  sameSite: StatementSync;
  jobMatch: StatementSync;
  oldListing: StatementSync;
  match: KeyMatch | undefined;
  joinedOtherJobs: boolean;
  incomingEntry: CachedPostingFacts | undefined;
  otherBoard: boolean;
  held: boolean;
}

export function resolveFoundIdentity(run: FoundJobRun) {
  Object.assign(run, matchStrongKeys(run));
  Object.assign(run, matchPostingNumbers(run));
  Object.assign(run, matchRequisitions(run));
  Object.assign(run, joinMatchingJobs(run));
  Object.assign(run, matchApplyTarget(run));
  Object.assign(run, matchListingFacts(run));
  Object.assign(run, readListingOwnership(run));
}
