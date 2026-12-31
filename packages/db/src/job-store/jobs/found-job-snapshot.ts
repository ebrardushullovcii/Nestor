import type { StatementSync, SQLOutputValue } from "node:sqlite";
import type { EmployerPageLocationEvidence, FoundJob } from "@nestor/contracts";
import {
  descriptionsMateriallyEqual,
  locationsMateriallyEqual,
  normalizeCompactFieldForCompare,
  normalizeListingWhitespace,
  normalizeSyncedEmployerLocation,
  sameListingCardText,
} from "../postings/listing-text-normalize";
import type { Statements } from "../shared/statements";
import { normalizeUrl } from "../postings/urls";
import { roleRangeEnd } from "../postings/employer-names";
import { applyPrefix, employerApplyTarget } from "../postings/apply-targets";
import { type CachedPostingFacts, postingFactsRevision } from "./posting-facts";
import type { JobKeys } from "./posting-keys";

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

export type SavedListingRecord = {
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
};

function compareCardEvidence(input: {
  job: FoundJob;
  preserveOwnFacts: boolean;
  existingFacts: Record<string, unknown>;
  repeatFullReadCoreUnchanged: boolean;
  fullRead: 0 | 1;
  employerLocation:
    | {
        pageUrl: string;
        quote: string;
        eligibilityNote?: string | undefined;
        location?: string | undefined;
      }
    | undefined;
}) {
  const {
    job,
    preserveOwnFacts,
    existingFacts,
    repeatFullReadCoreUnchanged,
    fullRead,
    employerLocation,
  } = input;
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
      locationsMateriallyEqual(existingFacts.listingLocation, listingLocation)
    );

  return { cardText, cardChanged, listingLocation, locationChanged };
}

function ownListingDisplay(input: {
  job: FoundJob;
  existingFacts: Record<string, unknown>;
  fullRead: 0 | 1;
  otherBoard: boolean;
  existingFullRead: number;
  existingRecord: SavedListingRecord | undefined;
  sameCanonicalApplyUrl: boolean;
}) {
  const {
    job,
    existingFacts,
    fullRead,
    otherBoard,
    existingFullRead,
    existingRecord,
    sameCanonicalApplyUrl,
  } = input;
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
    descriptionsMateriallyEqual(existingRecord.description, job.description);

  // Another board's sighting must not overwrite or backfill an already-complete
  // saved listing's own fields (and spuriously fire fit triggers).

  return { employerLocation, displayLocation, repeatFullReadCoreUnchanged };
}

function chooseOwnListingFields(input: {
  repeatFullReadCoreUnchanged: boolean;
  existingRecord: SavedListingRecord | undefined;
  job: FoundJob;
  displayLocation: string;
  effectiveWorkModes: number;
  locationEvidenceChanged: boolean;
  workModes: number;
  effectiveSalaryText: string | null;
  effectiveApplyUrl: string | null;
  applyUrl: string | null;
}) {
  const {
    repeatFullReadCoreUnchanged,
    existingRecord,
    job,
    displayLocation,
    workModes,
    applyUrl,
  } = input;
  let {
    effectiveWorkModes,
    locationEvidenceChanged,
    effectiveSalaryText,
    effectiveApplyUrl,
  } = input;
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
          normalizeCompactFieldForCompare(existingRecord.salary_text ?? "")
        ? job.salaryText
        : existingRecord.salary_text
      : job.salaryText;
  effectiveApplyUrl =
    repeatFullReadCoreUnchanged && existingRecord
      ? existingRecord.apply_url
      : applyUrl;

  return {
    nextTitle,
    nextCompany,
    nextLocation,
    effectiveWorkModes,
    locationEvidenceChanged,
    effectiveSalaryText,
    effectiveApplyUrl,
  };
}
