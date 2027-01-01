import { createHash } from "node:crypto";
import type { ListingCard } from "@nestor/contracts";
import {
  CARD_VOLATILE_BADGE_LINE,
  normalizeCardText,
  normalizeLegacyV3CardText,
  normalizeListingWhitespace,
  normalizePreInlineAgeV3CardText,
  normalizePreSecondsV3CardText,
} from "../../postings/listing-text-normalize";
import type { Statements } from "../../shared/statements";
import { normalizeUrl } from "../../postings/urls";
import type { StoredListing } from "./listing-card-record";

export const CARD_FINGERPRINT_VERSION = "v3:";

const LEGACY_V2_FINGERPRINT_VERSION = "v2:";

export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const text = normalizeListingWhitespace;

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

export function legacyJsonMetadataMatchesCard(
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

export function legacyV1CardFingerprint(card: ListingCard): string {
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

export function legacyV2CardFingerprint(card: ListingCard): string {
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

export function legacyBrowserCardMatchesStoredRow(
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

export function cardFingerprint(card: ListingCard): string {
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
export function legacyV3CardFingerprint(card: ListingCard): string {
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

export function preSecondsV3CardFingerprint(card: ListingCard): string {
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

export function preInlineAgeV3CardFingerprint(card: ListingCard): string {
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
