import { EMPLOYER_SUFFIXES } from "@nestor/contracts";
import {
  sanitizeRecordedUrl,
  stripUrlCredentials,
} from "@nestor/core/run-trace";
import type { ApplyAnswerSources } from "../types";

function employerTokens(name: string | null | undefined): string[] {
  if (!name) return [];
  const tokens = name
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  while (tokens.length > 1 && EMPLOYER_SUFFIXES.has(tokens.at(-1)!)) {
    tokens.pop();
  }
  return tokens;
}

/** Normalized employer match across common legal/regional suffixes. */
export function isSameEmployer(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = employerTokens(left);
  const b = employerTokens(right);
  if (!a.length || !b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return (
    shorter.join("").length >= 3 &&
    shorter.every((token, index) => longer[index] === token)
  );
}

const CANONICAL_POSTING_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);

const UUID_SEGMENT =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

const TRACKING_PARAMETERS = new Set([
  "gh_src",
  "lever-source",
  "ref",
  "referrer",
  "source",
  "sourceid",
  "trackingid",
  "trk",
]);

function hasPostingIdentifierSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d+$/u.test(segment)) return true;
  if (/^[a-z0-9][a-z0-9_-]*$/iu.test(segment) && /\d/u.test(segment)) {
    if (/^v\d{1,2}$/iu.test(segment)) return false;
    return true;
  }
  return false;
}

export function normalizedUrlKey(
  url: string | null | undefined,
): string | null {
  const parsed = URL.parse(url ?? "");
  if (!parsed) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  stripUrlCredentials(parsed);
  for (const name of [...parsed.searchParams.keys()]) {
    const lower = name.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_PARAMETERS.has(lower)) {
      parsed.searchParams.delete(name);
    }
  }
  parsed.searchParams.sort();
  const segments = parsed.pathname
    .replace(/\/+$/u, "")
    .split("/")
    .filter(Boolean);
  if (
    segments.length >= 3 &&
    CANONICAL_POSTING_TAIL_SEGMENTS.has(segments.at(-1)!.toLowerCase()) &&
    hasPostingIdentifierSegment(segments.at(-2)!)
  ) {
    segments.pop();
  }
  const normalizedSegments = segments.map((segment, index) =>
    index < segments.length - 1 || UUID_SEGMENT.test(segment)
      ? segment.toLowerCase()
      : segment,
  );
  const pathname = normalizedSegments.length
    ? `/${normalizedSegments.join("/")}`
    : "/";
  const routeHash =
    parsed.hash.startsWith("#/") || parsed.hash.startsWith("#!")
      ? parsed.hash
      : "";
  return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}${routeHash}`;
}

function hasMultipleEmployers(companies: readonly string[]): boolean {
  for (let i = 0; i < companies.length; i++) {
    for (let j = i + 1; j < companies.length; j++) {
      if (!isSameEmployer(companies[i], companies[j])) return true;
    }
  }
  return false;
}

export function employersKnownAndIncompatible(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  return (
    employerTokens(left).length > 0 &&
    employerTokens(right).length > 0 &&
    !isSameEmployer(left, right)
  );
}

export type SanitizedHistoryApplication = Omit<
  NonNullable<ApplyAnswerSources["history"]>["applications"][number],
  "url"
> & { url?: string };

export function sanitizeApplicationRecordUrls<
  T extends NonNullable<ApplyAnswerSources["history"]>["applications"][number],
>(record: T): Omit<T, "url"> & { url?: string } {
  const { url: rawUrl, ...rest } = record;
  const url = sanitizeRecordedUrl(rawUrl) ?? undefined;
  const applyUrl = record.applyUrl
    ? sanitizeRecordedUrl(record.applyUrl)
    : null;
  const recordedUrls = record.recordedUrls
    ?.map((entry) => sanitizeRecordedUrl(entry))
    .filter((entry): entry is string => Boolean(entry));
  return {
    ...rest,
    ...(url !== undefined ? { url } : {}),
    applyUrl,
    ...(record.reviewPageUrl
      ? {
          reviewPageUrl: sanitizeRecordedUrl(record.reviewPageUrl) ?? undefined,
        }
      : {}),
    ...(record.sightings
      ? {
          sightings: record.sightings.flatMap((sighting) => {
            const url = sanitizeRecordedUrl(sighting.url);
            const applyUrl = sanitizeRecordedUrl(sighting.applyUrl);
            return url || applyUrl
              ? [{ ...(url ? { url } : {}), ...(applyUrl ? { applyUrl } : {}) }]
              : [];
          }),
        }
      : {}),
    ...(record.sendForms
      ? {
          sendForms: record.sendForms.map(({ pageUrl, ...form }) => {
            const safe = sanitizeRecordedUrl(pageUrl);
            return safe ? { ...form, pageUrl: safe } : form;
          }),
        }
      : {}),
    ...(record.recordedUrls !== undefined
      ? recordedUrls?.length
        ? { recordedUrls }
        : { recordedUrls: undefined }
      : {}),
  };
}

function urlOrigin(url: string | null | undefined): string | null {
  return URL.parse(url ?? "")?.origin ?? null;
}

function firstPathSegment(url: string | null | undefined): string | null {
  const parsed = URL.parse(url ?? "");
  if (!parsed) return null;
  const segment = parsed.pathname.split("/").find(Boolean);
  return segment ? segment.toLowerCase() : null;
}

// Keep the provenance of each address. Two board listings can lead to
// the same intake, and a receipt can name a different destination again.
export function recordAddresses(application: SanitizedHistoryApplication) {
  const addresses = new Map<string, Set<string>>();
  const add = (kind: string, url?: string | null) => {
    if (!url) return;
    const kinds = addresses.get(url) ?? new Set<string>();
    kinds.add(kind);
    addresses.set(url, kinds);
  };
  add("form", application.applyUrl);
  add("listing", application.url);
  for (const sighting of application.sightings ?? []) {
    add("listing", sighting.url);
    add("form", sighting.applyUrl);
  }
  add("review", application.reviewPageUrl);
  for (const form of application.sendForms ?? []) add("prePress", form.pageUrl);
  for (const url of application.recordedUrls ?? []) add("recorded", url);
  for (const outcome of [
    application.submissionOutcome,
    ...(application.otherSendOutcomes ?? []),
  ]) {
    for (const { destination } of outcome?.evidence ?? [])
      add(
        "receipt",
        sanitizeRecordedUrl(destination.origin + destination.safePath),
      );
  }
  return addresses;
}

export function compactUnrelatedApplication(
  record: SanitizedHistoryApplication & {
    tracker?:
      | NonNullable<ApplyAnswerSources["history"]>["tracker"][number]
      | undefined;
  },
) {
  return {
    source: record.source,
    id: record.id,
    jobId: record.jobId,
    company: record.company,
    title: record.title,
    location: record.location,
    state: record.state,
    submittedAt: record.submittedAt,
    updatedAt: record.updatedAt,
    ...(record.url !== undefined ? { url: record.url } : {}),
    applyUrl: record.applyUrl,
    ...(record.submissionOutcome
      ? {
          submissionOutcome: {
            outcome: record.submissionOutcome.outcome,
            attemptedAt: record.submissionOutcome.attemptedAt,
            verifiedAt: record.submissionOutcome.verifiedAt,
          },
        }
      : {}),
    ...(record.tracker
      ? {
          tracker: {
            status: record.tracker.status,
            statusAt: record.tracker.statusAt,
            appliedAt: record.tracker.appliedAt,
            ...(record.tracker.events.length
              ? { events: record.tracker.events }
              : {}),
          },
        }
      : {}),
  };
}

export function normalizeJobTitle(title: string | null | undefined): string {
  return (title ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

/** The site of an address, and its first folder, which many boards give to one employer. */
export function sitePlaces(url: string): string[] {
  const origin = urlOrigin(url);
  if (!origin) return [];
  const segment = firstPathSegment(url);
  return segment ? [origin, `${origin}/${segment}`] : [origin];
}

/** The sites, or folders of a shared site, where this application's addresses name one employer only. */
export function placesOfOneEmployer(
  urls: readonly string[],
  named: readonly { company: string | null | undefined; urls: string[] }[],
): Set<string> {
  const companies = new Map<string, Set<string>>();
  for (const { company, urls: companyUrls } of named) {
    const name = company?.trim();
    if (!name || !employerTokens(name).length) continue;
    for (const place of companyUrls.flatMap(sitePlaces)) {
      const known = companies.get(place) ?? new Set();
      companies.set(place, known.add(name));
    }
  }
  const hasOneEmployer = (place: string) =>
    !hasMultipleEmployers([...(companies.get(place) ?? [])]);
  const places = new Set<string>();
  for (const url of urls) {
    const widest = sitePlaces(url).find(hasOneEmployer);
    if (widest) places.add(widest);
  }
  return places;
}
