import { createHash } from "node:crypto";
import type { FoundJob, ListingCard } from "@nestor/contracts";

import { toWorkModeMask } from "./job-list";
import {
  CARD_VOLATILE_BADGE_LINE,
  normalizeCardText,
  normalizeLegacyV3CardText,
  normalizeListingWhitespace,
  normalizePreInlineAgeV3CardText,
  normalizePreSecondsV3CardText,
} from "../postings/listing-text-normalize";

import type { Statements } from "../shared/statements";
import { normalizeUrl, sanitizeApplyUrl } from "../postings/urls";
import { sameEmployer } from "../postings/employer-names";
import { effectiveSubmittedLedgerOutcomes } from "../sends/effective-ledger-outcomes";

export const LISTING_CARD_EVIDENCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS listing_card_evidence (
  url TEXT NOT NULL,
  source_id TEXT NOT NULL,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  record_fingerprint TEXT NOT NULL,
  PRIMARY KEY (url, source_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS listing_card_evidence_by_job ON listing_card_evidence(job_id);
`;

const CARD_FINGERPRINT_VERSION = "v3:";
const LEGACY_V2_FINGERPRINT_VERSION = "v2:";
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text = normalizeListingWhitespace;
const LEGACY_V2_AGE_OR_POSTED_LINE =
  /^(?:(?:Posted\s+)?\d+\s+(?:minutes?|hours?|days?|weeks?)\s+ago|Posted:\s+\d{4}-\d{2}-\d{2})$/iu;
const STANDARD_FEED_CARD_PREFIX =
  /^(?:Company|Location|Work mode|Department|Team|Employment type|Posted|Application deadline|Compensation):/iu;
function formatLegacyMetaValue(
  raw: unknown,
  seen: WeakSet<object> = new WeakSet(),
): string {
  if (typeof raw === "string") return raw.replace(/\s+/gu, " ").trim();
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  if (Array.isArray(raw)) {
    if (seen.has(raw)) return "";
    seen.add(raw);
    try {
      return raw
        .map((entry) => formatLegacyMetaValue(entry, seen))
        .filter(Boolean)
        .join(", ");
    } finally {
      seen.delete(raw);
    }
  }
  if (raw && typeof raw === "object") {
    if (seen.has(raw)) return "";
    seen.add(raw);
    try {
      const entries = Object.entries(raw as Record<string, unknown>).filter(
        ([, value]) => value !== null && value !== undefined,
      );
      if (!entries.length) return "";
      const nonIdEntries = entries.filter(
        ([key]) => !/^(?:id|uuid)$/iu.test(key),
      );
      const effective = nonIdEntries.length ? nonIdEntries : entries;
      if (effective.length === 1) {
        const [onlyKey, onlyValue] = effective[0]!;
        if (/^(?:name|label|title|value|text)$/iu.test(onlyKey)) {
          return formatLegacyMetaValue(onlyValue, seen);
        }
      }
      return effective
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, value]) => {
          const formatted = formatLegacyMetaValue(value, seen);
          return formatted ? `${key}: ${formatted}` : "";
        })
        .filter(Boolean)
        .join(", ");
    } finally {
      seen.delete(raw);
    }
  }
  return "";
}
function legacyJsonMetadataMatchesCard(
  storedCardText: string,
  cardText: string,
): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(storedCardText);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const metadata = (parsed as { metadata?: unknown }).metadata;
  const metaRecord =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  const legacyDeadline =
    typeof metaRecord.applicationDeadline === "string"
      ? text(metaRecord.applicationDeadline)
      : "";
  const lines = cardText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const bodyLines = lines.slice(1);
  const newDeadlineLine = bodyLines.find((line) =>
    /^Application deadline:/iu.test(line),
  );
  const newDeadline = newDeadlineLine
    ? text(newDeadlineLine.replace(/^Application deadline:\s*/iu, ""))
    : "";
  if (legacyDeadline !== newDeadline) return false;

  const legacyCustom: string[] = [];
  const rawCustom = metaRecord.customMetadata;
  if (rawCustom && typeof rawCustom === "object" && !Array.isArray(rawCustom)) {
    for (const [name, value] of Object.entries(
      rawCustom as Record<string, unknown>,
    )) {
      const key = name.trim();
      if (!key || value === null || value === undefined) continue;
      const formatted = formatLegacyMetaValue(value);
      if (formatted)
        legacyCustom.push(text(`${key}: ${formatted}`).toLowerCase());
    }
  }
  const newCustom = bodyLines
    .filter(
      (line) =>
        !CARD_VOLATILE_BADGE_LINE.test(line) &&
        !STANDARD_FEED_CARD_PREFIX.test(line),
    )
    .map((line) => text(line).toLowerCase());
  legacyCustom.sort();
  newCustom.sort();
  if (legacyCustom.length !== newCustom.length) return false;
  return legacyCustom.every((line, index) => line === newCustom[index]);
}
function legacyV1CardFingerprint(card: ListingCard): string {
  return hash({
    title: card.title,
    text: text(
      card.text.replace(
        /^(?:Posted\s+)?\d+\s+(?:minutes?|hours?|days?|weeks?)\s+ago\s*$/gimu,
        "",
      ),
    ),
    company: card.companyHint,
    location: card.locationHint,
    closed: card.closed ?? false,
    sourceJobId: card.sourceJobId,
    listingText:
      card.listingText === undefined ? undefined : text(card.listingText),
    providerFacts: card.providerFacts
      ? {
          company: card.providerFacts.company,
          location: card.providerFacts.location,
          workModes: [...card.providerFacts.workModes].sort(),
          employmentType: card.providerFacts.employmentType,
          salaryText: card.providerFacts.salaryText,
          applyUrl: card.providerFacts.applyUrl,
        }
      : undefined,
  });
}

function legacyV2CardFingerprint(card: ListingCard): string {
  const legacyV2Text = text(
    card.text
      .split("\n")
      .filter((line) => !LEGACY_V2_AGE_OR_POSTED_LINE.test(line.trim()))
      .join("\n"),
  );
  return `${LEGACY_V2_FINGERPRINT_VERSION}${hash({
    title: card.title,
    text: legacyV2Text,
    company: card.companyHint,
    location: card.locationHint,
    closed: card.closed ?? false,
    sourceJobId: card.sourceJobId,
    listingText:
      card.listingText === undefined ? undefined : text(card.listingText),
    providerFacts: card.providerFacts
      ? {
          company: card.providerFacts.company,
          location: card.providerFacts.location,
          workModes: [...card.providerFacts.workModes].sort(),
          employmentType: card.providerFacts.employmentType,
          salaryText: card.providerFacts.salaryText,
          applyUrl: card.providerFacts.applyUrl,
        }
      : undefined,
  })}`;
}

function legacyBrowserCardMatchesStoredRow(
  sql: Statements,
  card: ListingCard,
  row: StoredListing,
): boolean {
  if (card.closed || !row.full_read) return false;
  const description = text(row.description);
  if (
    !description ||
    description === text(row.title) ||
    description === text([row.title, row.location].join(" "))
  ) {
    return false;
  }
  if (text(card.title) !== text(row.title)) return false;
  if (card.companyHint && text(card.companyHint) !== text(row.company))
    return false;
  if (card.locationHint && text(card.locationHint) !== text(row.location))
    return false;
  if (
    card.listingText !== undefined &&
    text(card.listingText) !== description
  ) {
    return false;
  }
  if (card.sourceJobId?.trim()) {
    const idKey = `id:${card.sourceId}:${card.sourceJobId.trim().toLowerCase()}`;
    const hasKey = sql(
      "SELECT 1 FROM job_keys WHERE job_id = ? AND key = ? LIMIT 1",
    ).get(row.id, idKey);
    if (!hasKey) return false;
  }
  const storedDetails = sql(
    `SELECT json_extract(facts_json, '$.listingCardText') AS cardText
     FROM job_details WHERE job_id = ?`,
  ).get(row.id) as { cardText: string | null } | undefined;
  const storedCardText = storedDetails?.cardText;
  if (!storedCardText || storedCardText.trimStart().startsWith("{")) {
    return false;
  }
  return normalizeCardText(storedCardText) === normalizeCardText(card.text);
}

function cardFingerprint(card: ListingCard): string {
  return `${CARD_FINGERPRINT_VERSION}${hash({
    title: card.title,
    // Relative age badges and feed Posted dates are not changed posting content.
    text: normalizeCardText(card.text),
    company: card.companyHint,
    location: card.locationHint,
    closed: card.closed ?? false,
    sourceJobId: card.sourceJobId,
    listingText:
      card.listingText === undefined ? undefined : text(card.listingText),
    providerFacts: card.providerFacts
      ? {
          company: card.providerFacts.company,
          location: card.providerFacts.location,
          workModes: [...card.providerFacts.workModes].sort(),
          employmentType: card.providerFacts.employmentType,
          salaryText: card.providerFacts.salaryText,
          applyUrl: card.providerFacts.applyUrl
            ? normalizeUrl(card.providerFacts.applyUrl)
            : card.providerFacts.applyUrl,
        }
      : undefined,
  })}`;
}

/**
 * Exact pre-expansion `v3:` card fingerprint (earlier badge pattern + raw
 * `providerFacts.applyUrl`) so existing stored `v3:` baselines upgrade
 * silently without triggering a one-time mass re-read on deploy.
 */
function legacyV3CardFingerprint(card: ListingCard): string {
  return `${CARD_FINGERPRINT_VERSION}${hash({
    title: card.title,
    text: normalizeLegacyV3CardText(card.text),
    company: card.companyHint,
    location: card.locationHint,
    closed: card.closed ?? false,
    sourceJobId: card.sourceJobId,
    listingText:
      card.listingText === undefined ? undefined : text(card.listingText),
    providerFacts: card.providerFacts
      ? {
          company: card.providerFacts.company,
          location: card.providerFacts.location,
          workModes: [...card.providerFacts.workModes].sort(),
          employmentType: card.providerFacts.employmentType,
          salaryText: card.providerFacts.salaryText,
          applyUrl: card.providerFacts.applyUrl,
        }
      : undefined,
  })}`;
}

function preSecondsV3CardFingerprint(card: ListingCard): string {
  return `${CARD_FINGERPRINT_VERSION}${hash({
    title: card.title,
    text: normalizePreSecondsV3CardText(card.text),
    company: card.companyHint,
    location: card.locationHint,
    closed: card.closed ?? false,
    sourceJobId: card.sourceJobId,
    listingText:
      card.listingText === undefined ? undefined : text(card.listingText),
    providerFacts: card.providerFacts
      ? {
          company: card.providerFacts.company,
          location: card.providerFacts.location,
          workModes: [...card.providerFacts.workModes].sort(),
          employmentType: card.providerFacts.employmentType,
          salaryText: card.providerFacts.salaryText,
          applyUrl: card.providerFacts.applyUrl
            ? normalizeUrl(card.providerFacts.applyUrl)
            : card.providerFacts.applyUrl,
        }
      : undefined,
  })}`;
}

function preInlineAgeV3CardFingerprint(card: ListingCard): string {
  return `${CARD_FINGERPRINT_VERSION}${hash({
    title: card.title,
    text: normalizePreInlineAgeV3CardText(card.text),
    company: card.companyHint,
    location: card.locationHint,
    closed: card.closed ?? false,
    sourceJobId: card.sourceJobId,
    listingText:
      card.listingText === undefined ? undefined : text(card.listingText),
    providerFacts: card.providerFacts
      ? {
          company: card.providerFacts.company,
          location: card.providerFacts.location,
          workModes: [...card.providerFacts.workModes].sort(),
          employmentType: card.providerFacts.employmentType,
          salaryText: card.providerFacts.salaryText,
          applyUrl: card.providerFacts.applyUrl
            ? normalizeUrl(card.providerFacts.applyUrl)
            : card.providerFacts.applyUrl,
        }
      : undefined,
  })}`;
}

interface StoredListing {
  id: number;
  title: string;
  company: string;
  location: string;
  work_modes: number;
  salary_text: string | null;
  apply_url: string | null;
  description: string;
  seniority: string | null;
  employment_type: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  full_read: number;
}
function storedListing(sql: Statements, id: number): StoredListing {
  return sql(`SELECT j.id,j.title,j.company,j.location,j.work_modes,j.salary_text,j.apply_url,
    d.description,d.seniority,d.employment_type,d.salary_min,d.salary_max,d.salary_currency,
    coalesce(json_extract(d.facts_json,'$.fullListingRead'),0) AS full_read
    FROM jobs j JOIN job_details d ON d.job_id=j.id WHERE j.id=?`).get(
    id,
  ) as unknown as StoredListing;
}

interface StoredListingWithLock extends Omit<StoredListing, "description"> {
  has_description: number;
  listing_url: string;
  posted_at: number;
  card_age: string | null;
  detail_age: string | null;
  stage: string;
  hide_owner: string | null;
  has_sent_app: number;
  has_active_app: number;
  has_send_outcome: number;
}

function storedListingWithLock(
  sql: Statements,
  id: number,
): StoredListingWithLock | undefined {
  return sql(
    `SELECT j.id,j.title,j.company,j.location,j.work_modes,j.salary_text,j.apply_url,
            CASE WHEN length(trim(coalesce(d.description, ''), ' ' || char(9, 10, 13))) > 0 THEN 1 ELSE 0 END AS has_description,
            d.seniority,d.employment_type,d.salary_min,d.salary_max,d.salary_currency,
            coalesce(json_extract(d.facts_json,'$.fullListingRead'),0) AS full_read,
            j.url AS listing_url, j.posted_at,
            json_extract(d.facts_json,'$.postingDateEvidence.card.text') AS card_age,
            json_extract(d.facts_json,'$.postingDateEvidence.detail.text') AS detail_age,
            j.stage,
            j.hide_owner,
            EXISTS(
              SELECT 1 FROM applications a
              WHERE a.job_id = j.id
                AND (a.submitted_at IS NOT NULL OR a.state IN ('submitted','uncertain'))
            ) AS has_sent_app,
            EXISTS(
              SELECT 1 FROM applications a
              WHERE a.job_id = j.id
                AND a.state IN ('queued','running','submitting','needs_you','ready')
            ) AS has_active_app,
            EXISTS(
              SELECT 1 FROM send_outcomes so
              WHERE so.job_id = CAST(j.id AS TEXT)
            ) AS has_send_outcome
     FROM jobs j JOIN job_details d ON d.job_id=j.id WHERE j.id=?`,
  ).get(id) as StoredListingWithLock | undefined;
}

/**
 * Postings already submitted/applied (always) or complete rows past `found`
 * (`shortlisted`, `resume`, active application, or person-dismissed `hidden`)
 * never trigger repeat discovery detail reads. System-hidden `age_retention`
 * rows and incomplete non-applied rows stay refreshable so reposts and
 * partial-read completions still run.
 */
function isLockedListingRow(
  sql: Statements,
  row: StoredListingWithLock,
): boolean {
  const isApplied =
    row.stage === "applied" ||
    row.has_sent_app === 1 ||
    (row.has_send_outcome === 1 &&
      effectiveSubmittedLedgerOutcomes(sql, row.id).length > 0);
  if (isApplied) return true;
  if (row.stage === "hidden") {
    return row.hide_owner === null || row.hide_owner === "person";
  }
  const complete = row.full_read === 1 && row.has_description === 1;
  if (!complete) return false;
  return (
    row.stage === "shortlisted" ||
    row.stage === "resume" ||
    row.has_active_app === 1
  );
}

/** Legacy application routes without a demonstrated connection need one own-page read.
 * A successful read records that binding, including legitimate external forms. */
function unboundApplyUrl(card: ListingCard, applyUrl: string): boolean {
  if (normalizeUrl(card.url) === normalizeUrl(applyUrl)) return false;
  try {
    const own = new URL(card.url),
      apply = new URL(applyUrl);
    const ownPath = own.pathname.replace(/\/$/u, ""),
      applyPath = apply.pathname.replace(/\/$/u, "");
    return (
      own.host !== apply.host ||
      ownPath === applyPath ||
      !applyPath.startsWith(`${ownPath}/`)
    );
  } catch {
    return true;
  }
}

/**
 * Revisit a board's apply hop until its landing is established. The old
 * boolean also counted refused requests, so only evidence for the current
 * apply URL can settle the lookup.
 */
function unfollowedBoardLink(
  sql: Statements,
  card: ListingCard,
  row: StoredListing,
): boolean {
  if (!row.apply_url) return false;
  try {
    const own = new URL(card.url),
      apply = new URL(row.apply_url);
    const host = (url: URL) =>
      url.hostname.toLowerCase().replace(/^www\./u, "");
    if (host(own) !== host(apply) || !unboundApplyUrl(card, row.apply_url))
      return false;
  } catch {
    return false;
  }
  const followed = sql(
    "SELECT json_extract(facts_json, '$.applyLinkFollowedUrl') AS url FROM job_details WHERE job_id=?",
  ).get(row.id) as { url: string | null } | undefined;
  return (
    !followed?.url || normalizeUrl(followed.url) !== normalizeUrl(row.apply_url)
  );
}

function providerCardMatchesStoredRow(
  sql: Statements,
  card: ListingCard,
  row: StoredListing,
): boolean {
  const facts = card.providerFacts;
  if (!facts || card.listingText === undefined || card.closed) return false;
  if (!row.full_read) return false;
  const listingDescription = text(card.listingText);
  if (!listingDescription) return false;
  if (text(card.title) !== text(row.title)) return false;
  if (text(facts.company) !== text(row.company)) return false;
  if (text(facts.location) !== text(row.location)) return false;
  if (toWorkModeMask(facts.workModes) !== row.work_modes) return false;
  if ((facts.employmentType ?? null) !== (row.employment_type ?? null))
    return false;
  if ((facts.salaryText ?? null) !== (row.salary_text ?? null)) return false;
  const expectedApplyUrl = sanitizeApplyUrl(facts.applyUrl);
  const storedDetails = sql(
    `SELECT json_extract(facts_json, '$.listingCardText') AS cardText,
            json_extract(facts_json, '$.applyLinkFollowedUrl') AS followedUrl
     FROM job_details WHERE job_id=?`,
  ).get(row.id) as
    | { cardText: string | null; followedUrl: string | null }
    | undefined;
  if (expectedApplyUrl !== null) {
    if (
      row.apply_url === null ||
      normalizeUrl(expectedApplyUrl) !== normalizeUrl(row.apply_url)
    )
      return false;
  } else if (row.apply_url !== null) {
    // Allow feeds that omit applyUrl when the saved row only points at the
    // listing URL itself or a followed board redirect; refresh if the feed
    // withdrew a previously supplied direct form URL.
    const sameAsListing =
      normalizeUrl(row.apply_url) === normalizeUrl(card.url);
    const sameAsFollowed =
      Boolean(storedDetails?.followedUrl) &&
      normalizeUrl(row.apply_url) === normalizeUrl(storedDetails!.followedUrl!);
    if (!sameAsListing && !sameAsFollowed) return false;
  }
  if (listingDescription !== text(row.description)) return false;
  // Compare card metadata semantically for one-time legacy JSON migration
  // and verbatim for already-clean cards so eligibility/deadline edits never
  // slip past migration.
  const storedCardText = storedDetails?.cardText;
  if (storedCardText) {
    if (storedCardText.trimStart().startsWith("{")) {
      if (!legacyJsonMetadataMatchesCard(storedCardText, card.text))
        return false;
    } else if (
      normalizeCardText(storedCardText) !== normalizeCardText(card.text)
    ) {
      return false;
    }
  }
  return true;
}

function legacyNeedsRead(card: ListingCard, row: StoredListing): boolean {
  const description = text(row.description);
  const providerOmitsApplyUrl =
    card.providerFacts !== undefined &&
    sanitizeApplyUrl(card.providerFacts.applyUrl) === null;
  if (
    !row.full_read ||
    !description ||
    (!row.apply_url && !providerOmitsApplyUrl)
  )
    return true;
  // Older readers could mark a description assembled from only the title
  // and location as complete. A new sighting should fetch the posting text.
  if (
    description === text(row.title) ||
    description === text([row.title, row.location].join(" "))
  )
    return true;
  if (text(card.title) !== text(row.title)) return true;
  if (card.companyHint && text(card.companyHint) !== text(row.company))
    return true;
  if (card.locationHint && text(card.locationHint) !== text(row.location))
    return true;
  if (
    card.listingText !== undefined &&
    text(card.listingText) !== text(row.description)
  )
    return true;
  const facts = card.providerFacts;
  if (facts) {
    const expectedApplyUrl = sanitizeApplyUrl(facts.applyUrl);
    const applyDiffers =
      expectedApplyUrl !== null
        ? row.apply_url === null ||
          normalizeUrl(expectedApplyUrl) !== normalizeUrl(row.apply_url)
        : row.apply_url !== null &&
          normalizeUrl(row.apply_url) !== normalizeUrl(card.url);
    if (
      facts.company !== row.company ||
      facts.location !== row.location ||
      toWorkModeMask(facts.workModes) !== row.work_modes ||
      applyDiffers ||
      facts.salaryText !== row.salary_text ||
      facts.employmentType !== row.employment_type
    )
      return true;
  }
  return row.apply_url ? unboundApplyUrl(card, row.apply_url) : false;
}

/** Reuse verified, unchanged source evidence across searches and restarts.
 * Old trustworthy rows acquire a baseline without a page/model call. Suspect
 * legacy rows are repaired once; failed repairs remain due. */
export function prepareListingCards(
  sql: Statements,
  cards: readonly ListingCard[],
): {
  cards: ListingCard[];
  refreshUrls: string[];
} {
  const refreshUrls: string[] = [];
  const findJob = sql("SELECT job_id FROM job_keys WHERE key=?");
  const findEvidence = sql(
    "SELECT fingerprint,record_fingerprint FROM listing_card_evidence WHERE url=? AND source_id=?",
  );
  return {
    cards: cards.map((card) => {
      const fingerprint = cardFingerprint(card),
        url = normalizeUrl(card.url);
      let match =
        (findJob.get(`url:${url}`) as { job_id: number } | undefined) ??
        (findJob.get(`alias:${url}`) as { job_id: number } | undefined);
      if (!match && !url.startsWith("www.")) {
        match =
          (findJob.get(`url:www.${url}`) as { job_id: number } | undefined) ??
          (findJob.get(`alias:www.${url}`) as { job_id: number } | undefined);
      }
      let matchedById = false;
      if (!match && card.sourceJobId?.trim()) {
        match = findJob.get(
          `id:${card.sourceId}:${card.sourceJobId.trim().toLowerCase()}`,
        ) as { job_id: number } | undefined;
        matchedById = match !== undefined;
      }
      if (match) {
        const storedWithLock = storedListingWithLock(sql, match.job_id);
        if (!storedWithLock) {
          return { ...card, evidenceFingerprint: fingerprint };
        }
        if (
          matchedById &&
          card.companyHint &&
          !sameEmployer(storedWithLock.company, card.companyHint)
        ) {
          return { ...card, evidenceFingerprint: fingerprint };
        }
        if (isLockedListingRow(sql, storedWithLock)) {
          return { ...card, evidenceFingerprint: fingerprint };
        }
        // Date badges change with the passage of time. A new kind of
        // publication evidence can repair an undated job, but the age and
        // observation time must stay outside both durable fingerprints.
        const {
          listing_url: ownUrl,
          posted_at: published,
          card_age: cardAge,
          detail_age: detailAge,
        } = storedWithLock;
        const descriptionRow = sql(
          "SELECT description FROM job_details WHERE job_id=?",
        ).get(match.job_id) as { description: string } | undefined;
        // Preserve exact StoredListing property order so hash(row) matches storedListing().
        const row: StoredListing = {
          id: storedWithLock.id,
          title: storedWithLock.title,
          company: storedWithLock.company,
          location: storedWithLock.location,
          work_modes: storedWithLock.work_modes,
          salary_text: storedWithLock.salary_text,
          apply_url: storedWithLock.apply_url,
          description: descriptionRow?.description ?? "",
          seniority: storedWithLock.seniority,
          employment_type: storedWithLock.employment_type,
          salary_min: storedWithLock.salary_min,
          salary_max: storedWithLock.salary_max,
          salary_currency: storedWithLock.salary_currency,
          full_read: storedWithLock.full_read,
        };
        const recordFingerprint = hash(row);
        const dates = card.providerFacts?.facts?.postingDateEvidence;
        const publication = card.postedAt ?? card.providerFacts?.postedAt;
        const hasNewDate =
          !published &&
          !card.closed &&
          storedWithLock.hide_owner !== "closed_listing" &&
          normalizeUrl(ownUrl) === url &&
          ((publication && Number.isFinite(Date.parse(publication))) ||
            (!cardAge &&
              ((card.postedAtText && card.postedAtObservedAt) ||
                dates?.card)) ||
            (!detailAge && dates?.detail));
        const directPrior = findEvidence.get(url, card.sourceId) as
          | { fingerprint: string; record_fingerprint: string }
          | undefined;
        const legacyWwwPrior =
          !directPrior && !url.startsWith("www.")
            ? (findEvidence.get(`www.${url}`, card.sourceId) as
                | { fingerprint: string; record_fingerprint: string }
                | undefined)
            : undefined;
        const prior = directPrior ?? legacyWwwPrior;
        const priorFromLegacyWww = Boolean(!directPrior && legacyWwwPrior);
        // A terminal response settles this exact card even if the earlier
        // live listing had an application link we never got to follow.
        const unfollowed =
          storedWithLock.hide_owner !== "closed_listing" &&
          unfollowedBoardLink(sql, card, row);
        // Only run the legacy migration shortcut when no v2 evidence baseline
        // exists yet. Once migrated, honor every change to the v3 fingerprint
        // (while silently upgrading pre-expansion v3 baselines whose record
        // fingerprint still matches).
        const alreadyMigrated =
          prior !== undefined &&
          prior.fingerprint.startsWith(CARD_FINGERPRINT_VERSION);
        const canSilentlyUpgradeLegacyV3 =
          alreadyMigrated &&
          !card.closed &&
          prior.record_fingerprint === recordFingerprint &&
          (prior.fingerprint === legacyV3CardFingerprint(card) ||
            prior.fingerprint === preInlineAgeV3CardFingerprint(card) ||
            prior.fingerprint === preSecondsV3CardFingerprint(card));
        const isProviderComplete =
          card.providerFacts !== undefined &&
          card.listingText !== undefined &&
          !card.closed;
        const canSilentlyMigrateLegacyBrowser =
          prior !== undefined &&
          !alreadyMigrated &&
          !isProviderComplete &&
          !card.closed &&
          prior.record_fingerprint === recordFingerprint &&
          row.full_read === 1 &&
          text(row.description).length > 0 &&
          (prior.fingerprint === legacyV1CardFingerprint(card) ||
            prior.fingerprint === legacyV2CardFingerprint(card) ||
            legacyBrowserCardMatchesStoredRow(sql, card, row));
        const needsRefresh =
          !alreadyMigrated && isProviderComplete
            ? unfollowed || !providerCardMatchesStoredRow(sql, card, row)
            : canSilentlyUpgradeLegacyV3 || canSilentlyMigrateLegacyBrowser
              ? unfollowed
              : (prior
                  ? prior.fingerprint !== fingerprint ||
                    prior.record_fingerprint !== recordFingerprint
                  : legacyNeedsRead(card, row)) || unfollowed;
        if (needsRefresh || hasNewDate) refreshUrls.push(card.url);
        else if (
          !prior ||
          priorFromLegacyWww ||
          prior.fingerprint !== fingerprint ||
          prior.record_fingerprint !== recordFingerprint
        )
          writeCardEvidence(
            sql,
            url,
            card.sourceId,
            match.job_id,
            fingerprint,
            recordFingerprint,
          );
      }
      return { ...card, evidenceFingerprint: fingerprint };
    }),
    refreshUrls,
  };
}

/**
 * Re-syncs `listing_card_evidence.record_fingerprint` after a trusted internal
 * update (such as pre-writer live listing refresh or employer-page location
 * evidence) so unchanged source cards do not trigger a redundant re-read on
 * the next discovery cycle.
 */
export function syncListingCardRecordFingerprint(
  sql: Statements,
  jobId: number,
): void {
  const hasEvidence = sql(
    "SELECT 1 FROM listing_card_evidence WHERE job_id = ? LIMIT 1",
  ).get(jobId);
  if (!hasEvidence) return;
  const row = storedListing(sql, jobId);
  if (!row) return;
  sql(
    "UPDATE listing_card_evidence SET record_fingerprint = ? WHERE job_id = ?",
  ).run(hash(row), jobId);
}

/** Remember a terminal response for this sighting only. Preserve the last
 * live description and other sources' evidence so a changed card can reopen. */
export function rememberClosedCards(
  sql: Statements,
  urls: readonly string[],
  cards: readonly ListingCard[],
): void {
  const closed = new Set(urls);
  const find = sql(`SELECT j.id FROM job_keys k JOIN jobs j ON j.id=k.job_id
    WHERE k.key=? AND j.stage='hidden' AND j.hide_owner='closed_listing'`);
  for (const card of cards) {
    if (!closed.has(card.url)) continue;
    const url = normalizeUrl(card.url);
    const row = find.get(`url:${url}`) as { id: number } | undefined;
    if (!row) continue;
    writeCardEvidence(
      sql,
      url,
      card.sourceId,
      row.id,
      cardFingerprint(card),
      hash(storedListing(sql, row.id)),
    );
  }
}

function writeCardEvidence(
  sql: Statements,
  url: string,
  sourceId: string,
  id: number,
  fingerprint: string,
  recordFingerprint: string,
): void {
  sql(`INSERT INTO listing_card_evidence(url,source_id,job_id,fingerprint,record_fingerprint) VALUES(?,?,?,?,?)
    ON CONFLICT(url,source_id) DO UPDATE SET job_id=excluded.job_id,fingerprint=excluded.fingerprint,record_fingerprint=excluded.record_fingerprint`).run(
    url,
    sourceId,
    id,
    fingerprint,
    recordFingerprint,
  );
  if (!url.startsWith("www.")) {
    sql("DELETE FROM listing_card_evidence WHERE url=? AND source_id=?").run(
      `www.${url}`,
      sourceId,
    );
  }
}

/** Bind only the exact card whose full read succeeded. A new model decision,
 * not a lookup or failed attempt, supplies the replacement posting facts. */
export function rememberListingCardReads(
  sql: Statements,
  jobs: readonly FoundJob[],
  ids: readonly number[],
): void {
  for (const [index, job] of jobs.entries()) {
    const evidence = job.listingCardEvidence,
      id = ids[index];
    if (!evidence || id === undefined || job.facts?.fullListingRead !== true)
      continue;
    const recordFingerprint = hash(storedListing(sql, id));
    // Other source cards keep their own fingerprints. A legitimate merged read
    // updates the record binding without making every unchanged alias due again.
    sql(
      "UPDATE listing_card_evidence SET record_fingerprint=? WHERE job_id=?",
    ).run(recordFingerprint, id);
    writeCardEvidence(
      sql,
      normalizeUrl(evidence.url),
      evidence.sourceId,
      id,
      evidence.fingerprint,
      recordFingerprint,
    );
  }
}
