import type { StatementSync, SQLOutputValue } from "node:sqlite";
import type { FoundJob } from "@nestor/contracts";
import type { Statements } from "../../shared/statements";
import { normalizeUrl } from "../../postings/urls";
import { roleRangeEnd } from "../../postings/employer-names";
import { applyPrefix, employerApplyTarget } from "../../postings/apply-targets";
import { type CachedPostingFacts, postingFactsRevision } from "../duplicates/posting-facts";
import type { JobKeys } from "../duplicates/posting-keys";
import {
  type SavedListingRecord,
  compareCardEvidence,
  ownListingDisplay,
  chooseOwnListingFields,
} from "./own-listing-fields";

export function refreshFoundListing(input: {
  oldListing: StatementSync;
  id: number;
  keys: JobKeys;
  cachedEntry: CachedPostingFacts | undefined;
  sql: Statements;
  expectedWrites: number | undefined;
  existingSighting: Record<string, SQLOutputValue> | undefined;
  sourceDateUpgradesPostedAt: boolean;
  preserveOwnFacts: boolean;
  verifiedRepostDateUpdate: boolean;
  authoritativePostedAt: number;
  postedAt: number;
  recountSources: StatementSync;
  knownSources: StatementSync;
  now: number;
  searchId: string | null;
  effectiveSalaryText: string | null;
  effectiveApplyUrl: string | null;
  effectiveWorkModes: number;
}) {
  const {
    oldListing,
    id,
    keys,
    cachedEntry,
    sql,
    expectedWrites,
    existingSighting,
    sourceDateUpgradesPostedAt,
    preserveOwnFacts,
    verifiedRepostDateUpdate,
    authoritativePostedAt,
    postedAt,
    recountSources,
    knownSources,
    now,
    searchId,
    effectiveSalaryText,
    effectiveApplyUrl,
    effectiveWorkModes,
  } = input;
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
}

function clearObsoleteApplyTarget(input: {
  previous: { url: string; apply_url: string | null };
  applyUrl: string | null;
  job: FoundJob;
  sql: Statements;
  id: number;
  keys: JobKeys;
}) {
  const { previous, applyUrl, job, sql, id, keys } = input;
  if (
    previous.apply_url &&
    normalizeUrl(previous.apply_url) !== normalizeUrl(applyUrl ?? job.url)
  ) {
    // An obsolete application link must not keep binding other postings
    // to this row after its own page corrected it.
    const previousTarget = normalizeUrl(previous.apply_url);
    const obsoleteKey = `url:${previousTarget}`;
    const prefix = applyPrefix(previousTarget);
    sql("DELETE FROM job_keys WHERE job_id=? AND key >= ? AND key < ?").run(
      id,
      prefix,
      roleRangeEnd(prefix),
    );
    sql(
      "UPDATE job_sightings SET apply_url=NULL WHERE job_id=? AND apply_url=? AND url<>?",
    ).run(id, previous.apply_url, job.url);
    if (
      obsoleteKey !== `url:${normalizeUrl(previous.url)}` &&
      obsoleteKey !== `url:${normalizeUrl(job.url)}` &&
      !keys.listingUrls.has(normalizeUrl(previous.apply_url))
    )
      sql("DELETE FROM job_keys WHERE job_id=? AND key=?").run(id, obsoleteKey);
  }
}

export function rebindFoundListing(input: {
  job: FoundJob;
  applyUrl: string | null;
  workModes: number;
  fullRead: 1 | 0;
  otherBoard: boolean;
  oldListing: StatementSync;
  id: number;
  sql: Statements;
  keys: JobKeys;
  repeatFullReadCoreUnchanged: boolean;
  existingRecord: SavedListingRecord | undefined;
  displayLocation: string;
  locationEvidenceChanged: boolean;
  rebindListing: StatementSync;
}) {
  const {
    job,
    applyUrl,
    workModes,
    fullRead,
    otherBoard,
    oldListing,
    id,
    sql,
    keys,
    repeatFullReadCoreUnchanged,
    existingRecord,
    displayLocation,
    rebindListing,
  } = input;
  let { locationEvidenceChanged } = input;
  let effectiveSalaryText = job.salaryText;
  let effectiveApplyUrl = applyUrl;
  let effectiveWorkModes = workModes;
  if (fullRead && !otherBoard) {
    const previous = oldListing.get(id) as {
      url: string;
      apply_url: string | null;
    };
    clearObsoleteApplyTarget({ previous, applyUrl, job, sql, id, keys });
    const result176 = chooseOwnListingFields({
      repeatFullReadCoreUnchanged,
      existingRecord,
      job,
      displayLocation,
      effectiveWorkModes,
      locationEvidenceChanged,
      workModes,
      effectiveSalaryText,
      effectiveApplyUrl,
      applyUrl,
    });
    const { nextTitle, nextCompany, nextLocation } = result176;
    ({
      effectiveWorkModes,
      locationEvidenceChanged,
      effectiveSalaryText,
      effectiveApplyUrl,
    } = result176);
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

  return {
    effectiveSalaryText,
    effectiveApplyUrl,
    effectiveWorkModes,
    locationEvidenceChanged,
  };
}

export function compareListingSnapshot(input: {
  job: FoundJob;
  existingFacts: Record<string, unknown>;
  fullRead: 1 | 0;
  otherBoard: boolean;
  existingFullRead: number;
  existingRecord: SavedListingRecord | undefined;
  sameCanonicalApplyUrl: boolean;
  held: boolean;
}) {
  const {
    job,
    existingFacts,
    fullRead,
    otherBoard,
    existingFullRead,
    existingRecord,
    sameCanonicalApplyUrl,
    held,
  } = input;
  const { employerLocation, displayLocation, repeatFullReadCoreUnchanged } =
    ownListingDisplay({
      job,
      existingFacts,
      fullRead,
      otherBoard,
      existingFullRead,
      existingRecord,
      sameCanonicalApplyUrl,
    });
  const preserveOwnFacts = held || (otherBoard && existingFullRead === 1);
  const { cardText, cardChanged, listingLocation, locationChanged } =
    compareCardEvidence({
      job,
      preserveOwnFacts,
      existingFacts,
      repeatFullReadCoreUnchanged,
      fullRead,
      employerLocation,
    });
  const posting =
    fullRead && !preserveOwnFacts ? job.facts?.employerPosting : undefined;
  const postingChanged =
    posting !== undefined &&
    JSON.stringify(posting) !== JSON.stringify(existingFacts.employerPosting);
  const locationEvidenceChanged =
    cardChanged || locationChanged || postingChanged;

  return {
    displayLocation,
    repeatFullReadCoreUnchanged,
    preserveOwnFacts,
    cardText,
    cardChanged,
    listingLocation,
    locationChanged,
    posting,
    postingChanged,
    locationEvidenceChanged,
  };
}

export function readSavedListing(sql: Statements, id: number) {
  const existingRecord = sql(
    `SELECT j.title, j.company, j.location, j.work_modes, j.salary_text,
                j.apply_url, j.posted_at, j.url, j.source_label,
                d.description, d.summary, d.seniority, d.employment_type,
                d.salary_min, d.salary_max, d.salary_currency, d.facts_json
         FROM jobs j
         JOIN job_details d ON d.job_id = j.id
         WHERE j.id = ?`,
  ).get(id) as SavedListingRecord | undefined;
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

  return { existingRecord, existingFacts, existingFullRead };
}
