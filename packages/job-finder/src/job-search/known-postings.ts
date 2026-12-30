import type { KnownJobUrlLookup, ListingCard } from "@nestor/contracts";
import type { JobStore } from "@nestor/db/job-store";
import { cardPayMatchesSavedSalary, extractCardPay } from "./card-pay";

export type KnownPostingStatus =
  | "applied"
  | "shortlisted"
  | "resume"
  | "hidden"
  | "saved";

export interface KnownPostingMatch {
  status: KnownPostingStatus;
  /** True when post-`found` (shortlisted/resume/applied/hidden) or holding an active/terminal application. */
  locked: boolean;
  /** How persisted state matched this posting. */
  matchedBy: "url" | "source_job_id" | "company_title";
  /** False when an unapplied saved row lacks a complete full read and still needs reading. */
  complete?: boolean;
}

export interface KnownPostingQuery {
  url?: string | null | undefined;
  sourceId?: string | null | undefined;
  sourceJobId?: string | null | undefined;
  company?: string | null | undefined;
  title?: string | null | undefined;
  /** Raw visible lines from a listing card for source-scoped normalized (company, title) matching. */
  cardLines?: readonly string[] | undefined;
}

export type KnownPostingDetailsLookup = (
  queries: readonly KnownPostingQuery[],
) => Promise<ReadonlyMap<number, KnownPostingMatch>>;

export interface KnownJobUrlLookupWithDetails extends KnownJobUrlLookup {
  lookupKnownPostings?: KnownPostingDetailsLookup;
}

type BrowserReadSkipReason =
  | "locked_stage_or_application"
  | "unchanged_v3_evidence"
  | "unchanged_browser_card";

/**
 * Marks a card produced by LLM browser-page extraction (`extractJobsFromPage`
 * without a full detail fetch) with a serializable boolean so the marker
 * survives shallow spreads (`{ ...card }`) and SQLite `search_listing_queue`
 * JSON round-trips.
 */
export function markBrowserExtractedCard<T extends ListingCard>(card: T): T {
  card.browserExtracted = true;
  return card;
}

function isBrowserExtractedCard(card: ListingCard): boolean {
  return Boolean(card.browserExtracted);
}

interface SkippedBrowserRead {
  card: ListingCard;
  jobId: number;
  foundBy: string | null;
  status: KnownPostingStatus;
  reason: BrowserReadSkipReason;
}

const TRACKING_PARAMETERS = new Set([
  "_ga",
  "_gl",
  "fbclid",
  "gclid",
  "gh_src",
  "lever-source",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "referrer",
  "source",
  "sourceid",
  "trackingid",
  "trk",
]);

const VOLATILE_SESSION_PARAMETERS = new Set([
  "dcr_sid",
  "session_id",
  "sessionid",
  "sid",
]);

const UUID_SEGMENT =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

const CANONICAL_POSTING_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);

const UNSTATED = new Set([
  "company not stated",
  "company not stated on card",
  "location not stated",
  "location not stated on card",
  "title not stated",
]);

const LEGAL_FORMS = new Set([
  "ag",
  "ab",
  "aps",
  "as",
  "asa",
  "bv",
  "co",
  "company",
  "corp",
  "corporation",
  "gmbh",
  "inc",
  "incorporated",
  "kg",
  "limited",
  "llc",
  "llp",
  "ltd",
  "nv",
  "oy",
  "oyj",
  "plc",
  "pty",
  "sa",
  "sarl",
  "sas",
  "se",
  "sl",
  "spa",
  "srl",
  "ug",
]);

const STATUS_PRIORITY: Record<KnownPostingStatus, number> = {
  applied: 5,
  resume: 4,
  shortlisted: 3,
  hidden: 2,
  saved: 1,
};

function hasPostingIdentifierSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d+$/u.test(segment)) return true;
  if (/^[a-z0-9][a-z0-9_-]*$/iu.test(segment) && /\d/u.test(segment)) {
    if (/^(?:v\d{1,2}|step[_-]?\d+|page[_-]?\d+)$/iu.test(segment))
      return false;
    return true;
  }
  return false;
}

/**
 * Canonical URL normalizer aligned with `@nestor/db`'s `job_keys` (`url:...`)
 * storage format: strips credentials, non-SPA fragments, tracking params,
 * volatile session IDs, and trailing apply/application suffixes on requisition
 * URLs.
 */
export function normalizeKnownUrl(value: string): string {
  try {
    const url = new URL(value.trim());
    url.username = "";
    url.password = "";
    if (!url.hash.startsWith("#/") && !url.hash.startsWith("#!")) {
      url.hash = "";
    }
    const rawSegments = url.pathname
      .replace(/\/+$/u, "")
      .split("/")
      .filter(Boolean);
    const leafPostingSegment =
      rawSegments.length >= 2 &&
      CANONICAL_POSTING_TAIL_SEGMENTS.has(rawSegments.at(-1)!.toLowerCase())
        ? rawSegments.at(-2)
        : rawSegments.at(-1);
    const leafIsUuid =
      leafPostingSegment !== undefined && UUID_SEGMENT.test(leafPostingSegment);
    for (const name of [...url.searchParams.keys()]) {
      const lower = name.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMETERS.has(lower)) {
        url.searchParams.delete(name);
        continue;
      }
      if (VOLATILE_SESSION_PARAMETERS.has(lower)) {
        const values = url.searchParams.getAll(name);
        const isVolatileSession =
          leafIsUuid ||
          (values.length > 0 &&
            values.every((val) => UUID_SEGMENT.test(val.trim())));
        if (isVolatileSession) {
          url.searchParams.delete(name);
        }
      }
    }
    url.searchParams.sort();
    const segments = [...rawSegments];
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
    const path = normalizedSegments.length
      ? `/${normalizedSegments.join("/")}`
      : "/";
    const host = url.host.toLowerCase().replace(/^www\.(?=[^/])/u, "");
    return `${host}${path}${url.search}${url.hash}`;
  } catch {
    return value.trim().toLowerCase();
  }
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim();
}

/** Placeholder text from a partial listing cannot name a saved site. */
export function hasListingName(value: string): boolean {
  const name = normalizeText(value);
  return name !== "" && !UNSTATED.has(name);
}

function employerName(value: string): string {
  const words = normalizeText(value).split(" ").filter(Boolean);
  while (words.length > 1 && LEGAL_FORMS.has(words.at(-1)!)) {
    words.pop();
  }
  return words.join(" ");
}

function sameEmployer(left: string, right: string): boolean {
  const [a, b] = [normalizeText(left), normalizeText(right)];
  if (!a || !b || UNSTATED.has(a) || UNSTATED.has(b) || a === b) return true;
  return employerName(left) === employerName(right);
}

function rolePrefix(company: string, title: string): string | null {
  const rawEmployer = normalizeText(company);
  const employer = employerName(company);
  const role = normalizeText(title);
  if (
    !rawEmployer ||
    !employer ||
    !role ||
    UNSTATED.has(rawEmployer) ||
    UNSTATED.has(role)
  ) {
    return null;
  }
  return `role:${employer}|${role}|`;
}

function roleRangeEnd(prefix: string): string {
  return `${prefix.slice(0, -1)}}`;
}

function trimmedNonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function latestOutcomeTimestampMs(parsed: {
  attemptedAt?: unknown;
  verifiedAt?: unknown;
  evidence?: unknown;
}): number {
  let maxMs = Number.NaN;
  const consider = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && (!Number.isFinite(maxMs) || ms > maxMs)) {
      maxMs = ms;
    }
  };
  consider(parsed.attemptedAt);
  consider(parsed.verifiedAt);
  if (Array.isArray(parsed.evidence)) {
    for (const item of parsed.evidence) {
      if (item && typeof item === "object") {
        consider((item as { observedAt?: unknown }).observedAt);
      }
    }
  }
  return maxMs;
}

/**
 * Checks whether the append-only send ledger has an effective `submitted`
 * outcome for `jobId` (honoring `send_keys` pointers and latest-revision
 * fallback identically to `@nestor/db`'s `effectiveSubmittedLedgerOutcomes`).
 */
function hasEffectiveSubmittedLedgerOutcome(
  store: JobStore,
  jobId: number,
): boolean {
  const rawOutcomes = store
    .sql(
      `SELECT rowid AS rowOrder, id, job_id AS jobId, value
       FROM send_outcomes
       WHERE job_id = ? AND json_valid(value)
       ORDER BY rowid ASC`,
    )
    .all(String(jobId)) as {
    rowOrder: number;
    id: string;
    jobId: string;
    value: string;
  }[];
  if (rawOutcomes.length === 0) return false;

  type ParsedOutcome = {
    rowOrder: number;
    id: string;
    jobId: string;
    outcome: string;
    idem: string | null;
    pf: string | null;
    tsMs: number;
  };

  const valid: ParsedOutcome[] = [];
  const byId = new Map<string, ParsedOutcome>();
  for (const row of rawOutcomes) {
    const parsed = parseJson(row.value) as {
      outcome?: unknown;
      idempotencyKey?: unknown;
      preflightId?: unknown;
      attemptedAt?: unknown;
      verifiedAt?: unknown;
      evidence?: unknown;
    } | null;
    const outcome = trimmedNonEmpty(parsed?.outcome);
    if (!outcome) continue;
    const entry: ParsedOutcome = {
      rowOrder: row.rowOrder,
      id: row.id,
      jobId: row.jobId,
      outcome,
      idem: trimmedNonEmpty(parsed?.idempotencyKey),
      pf: trimmedNonEmpty(parsed?.preflightId),
      tsMs: parsed ? latestOutcomeTimestampMs(parsed) : Number.NaN,
    };
    valid.push(entry);
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  if (valid.length === 0) return false;

  type KeyPointer = {
    idempotencyKey: string;
    preflightId: string;
    outcomeId: string | null;
    outcome: string | null;
  };
  const keysByIdem = new Map<string, KeyPointer>();
  const keysByPf = new Map<string, KeyPointer>();
  const keyLookup = store.sql(
    `SELECT idempotency_key AS idempotencyKey, preflight_id AS preflightId, value
     FROM send_keys
     WHERE (idempotency_key = ? OR preflight_id = ?) AND json_valid(value)`,
  );
  const queriedPairs = new Set<string>();
  for (const entry of valid) {
    const pairKey = `${entry.idem ?? ""}\0${entry.pf ?? ""}`;
    if (queriedPairs.has(pairKey)) continue;
    queriedPairs.add(pairKey);
    const keyRows = keyLookup.all(entry.idem ?? "", entry.pf ?? "") as {
      idempotencyKey: string;
      preflightId: string;
      value: string;
    }[];
    for (const row of keyRows) {
      const parsed = parseJson(row.value) as {
        outcomeId?: unknown;
        outcome?: unknown;
      } | null;
      const pointer: KeyPointer = {
        idempotencyKey: row.idempotencyKey,
        preflightId: row.preflightId,
        outcomeId: trimmedNonEmpty(parsed?.outcomeId),
        outcome: trimmedNonEmpty(parsed?.outcome),
      };
      if (!keysByIdem.has(pointer.idempotencyKey)) {
        keysByIdem.set(pointer.idempotencyKey, pointer);
      }
      if (!keysByPf.has(pointer.preflightId)) {
        keysByPf.set(pointer.preflightId, pointer);
      }
    }
  }

  const fallbackGroups = new Map<string, ParsedOutcome[]>();
  for (const entry of valid) {
    const idemKey = entry.idem ? keysByIdem.get(entry.idem) : undefined;
    const matchedKey =
      idemKey ?? (entry.pf ? keysByPf.get(entry.pf) : undefined);
    const matchedBy = idemKey ? "idem" : matchedKey ? "pf" : null;
    const target = matchedKey?.outcomeId
      ? byId.get(matchedKey.outcomeId)
      : undefined;
    const pointerOwnerMatches =
      target !== undefined &&
      matchedKey !== undefined &&
      matchedKey.outcome !== null &&
      target.jobId === entry.jobId &&
      target.outcome === matchedKey.outcome &&
      ((matchedBy === "idem" &&
        target.idem !== null &&
        target.idem === matchedKey.idempotencyKey) ||
        (matchedBy === "pf" &&
          target.pf !== null &&
          target.pf === matchedKey.preflightId));

    if (pointerOwnerMatches) {
      if (
        entry.id === matchedKey.outcomeId &&
        entry.outcome === matchedKey.outcome &&
        entry.outcome === "submitted"
      ) {
        return true;
      }
      continue;
    }

    const fallbackKey = entry.idem
      ? `idem:${entry.idem}`
      : entry.pf
        ? `pf:${entry.pf}`
        : `id:${entry.id}`;
    const group = fallbackGroups.get(fallbackKey);
    if (group) group.push(entry);
    else fallbackGroups.set(fallbackKey, [entry]);
  }

  for (const group of fallbackGroups.values()) {
    let best = group[0]!;
    for (let i = 1; i < group.length; i += 1) {
      const candidate = group[i]!;
      const bestHasTs = Number.isFinite(best.tsMs);
      const candHasTs = Number.isFinite(candidate.tsMs);
      let candidateWins = false;
      if (candHasTs && !bestHasTs) {
        candidateWins = true;
      } else if (candHasTs && bestHasTs && candidate.tsMs !== best.tsMs) {
        candidateWins = candidate.tsMs > best.tsMs;
      } else {
        candidateWins = candidate.rowOrder > best.rowOrder;
      }
      if (candidateWins) best = candidate;
    }
    if (best.outcome === "submitted") return true;
  }
  return false;
}

interface StoredJobState {
  id: number;
  stage: string;
  company: string;
  title: string;
  location: string;
  /** Saved `jobs.work_modes` bitmask (remote 1, hybrid 2, onsite 4, flexible 8). */
  workModes: number;
  salaryText: string | null;
  foundBy: string | null;
  status: KnownPostingStatus;
  locked: boolean;
  complete: boolean;
}

function loadJobState(
  store: JobStore,
  jobId: number,
  cache: Map<number, StoredJobState | null>,
): StoredJobState | null {
  if (cache.has(jobId)) return cache.get(jobId) ?? null;
  const row = store
    .sql(
      `SELECT j.id,
              j.stage,
              j.hide_owner AS hideOwner,
              j.company,
              j.title,
              j.location,
              j.work_modes AS workModes,
              j.salary_text AS salaryText,
              j.found_by AS foundBy,
              coalesce(json_extract(d.facts_json, '$.fullListingRead'), 0) AS fullRead,
              length(trim(coalesce(d.description, ''))) AS descLen,
              EXISTS(
                SELECT 1 FROM applications a
                WHERE a.job_id = j.id
                  AND (a.submitted_at IS NOT NULL OR a.state IN ('submitted', 'uncertain'))
              ) AS hasSentApp,
              EXISTS(
                SELECT 1 FROM applications a
                WHERE a.job_id = j.id
                  AND a.state IN ('queued', 'running', 'submitting', 'needs_you', 'ready')
              ) AS hasActiveApp,
              EXISTS(
                SELECT 1 FROM send_outcomes so
                WHERE so.job_id = CAST(j.id AS TEXT)
              ) AS hasSendOutcome
       FROM jobs j
       LEFT JOIN job_details d ON d.job_id = j.id
       WHERE j.id = ?`,
    )
    .get(jobId) as
    | {
        id: number;
        stage: string;
        hideOwner: string | null;
        company: string;
        title: string;
        location: string;
        workModes: number | null;
        salaryText: string | null;
        foundBy: string | null;
        fullRead: number;
        descLen: number;
        hasSentApp: number;
        hasActiveApp: number;
        hasSendOutcome: number;
      }
    | undefined;
  if (!row) {
    cache.set(jobId, null);
    return null;
  }
  const complete = row.fullRead === 1 && row.descLen > 0;
  const isApplied =
    row.stage === "applied" ||
    row.hasSentApp === 1 ||
    (row.hasSendOutcome === 1 &&
      hasEffectiveSubmittedLedgerOutcome(store, row.id));
  let status: KnownPostingStatus;
  let locked: boolean;
  if (isApplied) {
    status = "applied";
    locked = true;
  } else if (row.stage === "resume") {
    status = "resume";
    locked = complete;
  } else if (row.stage === "shortlisted" || row.hasActiveApp === 1) {
    status = "shortlisted";
    locked = complete;
  } else if (row.stage === "hidden") {
    status = "hidden";
    // Only person-dismissed hidden rows lock discovery refreshes; system
    // `age_retention` / `closed_listing` hides remain refreshable for reposts.
    locked = row.hideOwner === null || row.hideOwner === "person";
  } else {
    status = "saved";
    locked = false;
  }
  const resolved: StoredJobState = {
    id: row.id,
    stage: row.stage,
    company: row.company,
    title: row.title,
    location: row.location,
    workModes: row.workModes ?? 0,
    salaryText: row.salaryText,
    foundBy: row.foundBy,
    status,
    locked,
    complete,
  };
  cache.set(jobId, resolved);
  return resolved;
}

const LOCATION_TRUNCATION_BADGE_RE =
  /(?:^|[\s,•·|;/–—-]+)\+\s*\d+\s+more(?:\s+(?:locations?|places?|cities|offices?|regions?|countries))?\b/giu;

const WORK_MODE_SEGMENT_RE =
  /^(?:(?:fully\s+|100%\s+)?remote(?:\s+only|\s+or\s+(?:in[- ]?office|on[- ]?site|onsite|hybrid))?|in[- ]?office|on[- ]?site|onsite|hybrid(?:\s+or\s+remote)?|work\s+from\s+home|wfh|telecommute|flexible|office)$/iu;

const LEADING_WORK_MODE_RE =
  /^(?:(?:fully\s+|100%\s+)?remote(?:\s+only|\s+or\s+(?:in[- ]?office|on[- ]?site|onsite|hybrid))?|in[- ]?office|on[- ]?site|onsite|hybrid(?:\s+or\s+remote)?|work\s+from\s+home|wfh|telecommute|flexible)(?:\s+(?:in|at))?\s+/iu;

const TRAILING_WORK_MODE_RE =
  /\s+(?:(?:fully\s+|100%\s+)?remote(?:\s+only)?|in[- ]?office|on[- ]?site|onsite|hybrid|work\s+from\s+home|wfh|telecommute|flexible|only)$/iu;

const BROAD_REMOTE_PLACE_RE =
  /^(?:everywhere|anywhere|worldwide|global|all\s+locations|work\s+from\s+anywhere)$/iu;

function foldLocationText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/&/gu, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const COUNTRY_NAME_ALIASES: Record<string, string> = {
  usa: "united states",
  "u s": "united states",
  "u s a": "united states",
  "united states of america": "united states",
  "u k": "united kingdom",
  "great britain": "united kingdom",
  britain: "united kingdom",
  "czech republic": "czechia",
  uae: "united arab emirates",
  holland: "netherlands",
  "hong kong sar china": "hong kong",
  "macao sar china": "macao",
};

const { ISO2_TO_COUNTRY, COUNTRY_NAMES } = (() => {
  const iso2 = new Map<string, string>();
  const names = new Set<string>(Object.values(COUNTRY_NAME_ALIASES));
  try {
    const display = new Intl.DisplayNames(["en"], { type: "region" });
    for (let first = 65; first <= 90; first += 1) {
      for (let second = 65; second <= 90; second += 1) {
        const code = String.fromCharCode(first, second);
        if (
          code === "ZZ" ||
          code === "UN" ||
          code === "EZ" ||
          code === "XA" ||
          code === "XB" ||
          code === "QO"
        ) {
          continue;
        }
        const resolved = display.of(code);
        if (
          !resolved ||
          resolved === code ||
          /Unknown Region|Pseudo|Outlying|United Nations|Eurozone/iu.test(
            resolved,
          )
        ) {
          continue;
        }
        const folded = foldLocationText(resolved);
        const canonical = COUNTRY_NAME_ALIASES[folded] ?? folded;
        iso2.set(code.toLowerCase(), canonical);
        names.add(canonical);
      }
    }
  } catch {
    // Fallback if ICU region data is unavailable in a minimal runtime.
  }
  return { ISO2_TO_COUNTRY: iso2, COUNTRY_NAMES: names };
})();

function canonicalCountryName(folded: string): string | null {
  const aliased = COUNTRY_NAME_ALIASES[folded] ?? folded;
  if (COUNTRY_NAMES.has(aliased)) return aliased;
  return null;
}

function isUnstatedLocation(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /^n\/a$/iu.test(trimmed)) return true;
  const norm = normalizeText(trimmed);
  return !norm || UNSTATED.has(norm);
}

interface ParsedPlace {
  parts: string[];
  country: string | null;
  rawLast: string;
}

type StatedWorkMode = "remote" | "hybrid" | "onsite";

interface ParsedLocation {
  places: ParsedPlace[];
  hasRemote: boolean;
  isBroadRemote: boolean;
  hasOnsiteOrHybrid: boolean;
  /** Work modes the location text itself names. */
  modes: Set<StatedWorkMode>;
}

function recordWorkModeToken(
  token: string,
  state: Pick<ParsedLocation, "hasRemote" | "hasOnsiteOrHybrid" | "modes">,
): void {
  if (/\b(?:remote|wfh|work\s+from\s+home|telecommute)\b/iu.test(token)) {
    state.hasRemote = true;
    state.modes.add("remote");
  }
  if (/\bhybrid\b/iu.test(token)) {
    state.hasOnsiteOrHybrid = true;
    state.modes.add("hybrid");
  }
  if (/\b(?:in[- ]?office|on[- ]?site|onsite|office)\b/iu.test(token)) {
    state.hasOnsiteOrHybrid = true;
    state.modes.add("onsite");
  }
}

function parseLocation(raw: string): ParsedLocation {
  const result: ParsedLocation = {
    places: [],
    hasRemote: false,
    isBroadRemote: false,
    hasOnsiteOrHybrid: false,
    modes: new Set(),
  };
  if (isUnstatedLocation(raw)) return result;

  const withoutTruncation = raw
    .replace(LOCATION_TRUNCATION_BADGE_RE, " ")
    .replace(/[()]+/gu, ", ");

  const topChunks = withoutTruncation
    .split(/(?:[;•·|/\n–—]+|\s+-\s+)/u)
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  const seenPlaces = new Set<string>();
  const pushPlace = (tuple: string[]) => {
    if (tuple.length === 0) return;
    const rawLast = tuple.at(-1)!;
    const lastFullCountry = canonicalCountryName(rawLast);
    const lastIsoCountry = lastFullCountry
      ? null
      : (ISO2_TO_COUNTRY.get(rawLast) ?? null);
    const country = lastFullCountry ?? lastIsoCountry;
    const parts = country ? [...tuple.slice(0, -1), country] : tuple;
    const dedupeKey = `${parts.join("|")}#${rawLast}`;
    if (seenPlaces.has(dedupeKey)) return;
    seenPlaces.add(dedupeKey);
    result.places.push({ parts, country, rawLast });
  };

  for (const chunk of topChunks) {
    if (isUnstatedLocation(chunk)) continue;
    const commaSegments: string[] = [];
    for (const rawSeg of chunk.split(",")) {
      let seg = foldLocationText(rawSeg);
      if (!seg || UNSTATED.has(seg)) continue;
      if (WORK_MODE_SEGMENT_RE.test(seg)) {
        recordWorkModeToken(seg, result);
        continue;
      }
      if (BROAD_REMOTE_PLACE_RE.test(seg)) {
        result.isBroadRemote = true;
        result.hasRemote = true;
        result.modes.add("remote");
        continue;
      }
      // Strip leading/trailing work-mode wrappers ("Remote Europe", "US Only", "Hybrid London").
      let changed = true;
      while (changed && seg) {
        changed = false;
        const leadMatch = LEADING_WORK_MODE_RE.exec(seg);
        if (leadMatch) {
          recordWorkModeToken(leadMatch[0], result);
          seg = seg.slice(leadMatch[0].length).trim();
          changed = true;
          continue;
        }
        const trailMatch = TRAILING_WORK_MODE_RE.exec(seg);
        if (trailMatch) {
          recordWorkModeToken(trailMatch[0], result);
          seg = seg.slice(0, seg.length - trailMatch[0].length).trim();
          changed = true;
        }
      }
      if (!seg || UNSTATED.has(seg)) continue;
      if (WORK_MODE_SEGMENT_RE.test(seg)) {
        recordWorkModeToken(seg, result);
        continue;
      }
      if (BROAD_REMOTE_PLACE_RE.test(seg)) {
        result.isBroadRemote = true;
        result.hasRemote = true;
        result.modes.add("remote");
        continue;
      }
      commaSegments.push(seg);
    }

    let currentTuple: string[] = [];
    for (let i = 0; i < commaSegments.length; i += 1) {
      const seg = commaSegments[i]!;
      const fullCountry = canonicalCountryName(seg);
      if (fullCountry) {
        currentTuple.push(fullCountry);
        pushPlace(currentTuple);
        currentTuple = [];
        continue;
      }
      if (ISO2_TO_COUNTRY.has(seg)) {
        const next = commaSegments[i + 1];
        const nextIsFullCountry =
          next !== undefined && canonicalCountryName(next) !== null;
        const afterNext = commaSegments[i + 2];
        const nextIsTrailingIsoCountry =
          currentTuple.length >= 1 &&
          next !== undefined &&
          ISO2_TO_COUNTRY.has(next) &&
          (afterNext === undefined ||
            (canonicalCountryName(afterNext) === null &&
              !ISO2_TO_COUNTRY.has(afterNext)));
        if (nextIsFullCountry || nextIsTrailingIsoCountry) {
          // Sub-national region code followed by its country (e.g. "San Francisco, CA, United States",
          // "València, VC, Spain", "Johannesburg, GP, ZA").
          currentTuple.push(seg);
          continue;
        }
        currentTuple.push(seg);
        pushPlace(currentTuple);
        currentTuple = [];
        continue;
      }
      currentTuple.push(seg);
    }
    pushPlace(currentTuple);
  }

  return result;
}

function isOrderedWordAnchoredSubsequence(abbr: string, full: string): boolean {
  const words = full.split(" ").filter(Boolean);
  for (let w = 0; w < words.length; w += 1) {
    if (!words[w]!.startsWith(abbr[0]!)) continue;
    const tail = words.slice(w).join(" ");
    let cursor = 0;
    let matched = true;
    for (const ch of abbr) {
      const found = tail.indexOf(ch, cursor);
      if (found < 0) {
        matched = false;
        break;
      }
      cursor = found + 1;
    }
    if (matched) return true;
  }
  return false;
}

function regionSegmentsMatch(left: string, right: string): boolean {
  if (left === right) return true;
  const leftIsCode = /^[a-z]{2,3}$/u.test(left);
  const rightIsCode = /^[a-z]{2,3}$/u.test(right);
  if (leftIsCode === rightIsCode) return false;
  const abbr = leftIsCode ? left : right;
  const full = leftIsCode ? right : left;
  if (full.length < 4) return false;
  if (isOrderedWordAnchoredSubsequence(abbr, full)) return true;
  // ISO 3166-2 `<initial>P` province codes (e.g. "GP" for "Gauteng [Province]").
  if (
    abbr.length === 2 &&
    abbr[1] === "p" &&
    full.split(" ").some((word) => word.startsWith(abbr[0]!))
  ) {
    return true;
  }
  return false;
}

function countrySegmentsMatch(
  left: string,
  leftRaw: string,
  right: string,
  rightRaw: string,
): boolean {
  if (left === right) return true;
  const leftCountry =
    canonicalCountryName(left) ?? ISO2_TO_COUNTRY.get(leftRaw) ?? null;
  const rightCountry =
    canonicalCountryName(right) ?? ISO2_TO_COUNTRY.get(rightRaw) ?? null;
  return leftCountry !== null && leftCountry === rightCountry;
}

function placeMatches(card: ParsedPlace, stored: ParsedPlace): boolean {
  const c = card.parts;
  const s = stored.parts;
  if (c.length === s.length && c.every((part, idx) => part === s[idx])) {
    return true;
  }
  // 1-part card place ("London" from "In office • London", or "GB" / "United Kingdom").
  if (c.length === 1) {
    const only = c[0]!;
    if (s.length === 1) {
      return (
        only === s[0] ||
        countrySegmentsMatch(only, card.rawLast, s[0]!, stored.rawLast)
      );
    }
    if (only === s[0]) return true;
    if (
      card.country !== null &&
      stored.country !== null &&
      card.country === stored.country
    ) {
      return true;
    }
    return false;
  }
  // 2-part card vs 2-part stored ("London, GB" vs "London, United Kingdom", "San Francisco, CA" vs "San Francisco, California").
  if (c.length === 2 && s.length === 2) {
    return (
      c[0] === s[0] &&
      (countrySegmentsMatch(c[1]!, card.rawLast, s[1]!, stored.rawLast) ||
        regionSegmentsMatch(card.rawLast, stored.rawLast))
    );
  }
  // 2-part card [city, country|region] vs 3-part stored [city, region, country].
  if (c.length === 2 && s.length === 3) {
    return (
      c[0] === s[0] &&
      (countrySegmentsMatch(c[1]!, card.rawLast, s[2]!, stored.rawLast) ||
        regionSegmentsMatch(card.rawLast, s[1]!))
    );
  }
  // 3-part card [city, region, country] vs 2-part stored [city, country|region] OR [region, country].
  if (c.length === 3 && s.length === 2) {
    if (
      c[0] === s[0] &&
      (countrySegmentsMatch(c[2]!, card.rawLast, s[1]!, stored.rawLast) ||
        regionSegmentsMatch(c[1]!, stored.rawLast))
    ) {
      return true;
    }
    // Card adds city to stored [region, country] (e.g. "London, England, United Kingdom" vs "England, United Kingdom").
    if (
      regionSegmentsMatch(c[1]!, s[0]!) &&
      countrySegmentsMatch(c[2]!, card.rawLast, s[1]!, stored.rawLast)
    ) {
      return true;
    }
    return false;
  }
  // 3-part card vs 3-part stored: same city + country + matching region/abbreviation.
  if (c.length === 3 && s.length === 3) {
    return (
      c[0] === s[0] &&
      countrySegmentsMatch(c[2]!, card.rawLast, s[2]!, stored.rawLast) &&
      regionSegmentsMatch(c[1]!, s[1]!)
    );
  }
  // Longer geographic tuples: match if city+country match or stored suffix (>=2 parts) matches card tail.
  if (c.length > 3 || s.length > 3) {
    if (
      c[0] === s[0] &&
      card.country !== null &&
      card.country === stored.country
    ) {
      return true;
    }
    if (
      s.length >= 2 &&
      c.length > s.length &&
      s.every((part, idx) => c[c.length - s.length + idx] === part)
    ) {
      return true;
    }
  }
  return false;
}

const CARD_WORK_MODE_LABEL_RE =
  /^(?:work\s*mode|workplace(?:\s+type)?|location|work\s+arrangement|work\s+type|schedule|setting)\s*:\s*/iu;

const CARD_TEXT_REMOTE_PHRASE_RE =
  /(?<!\b(?:no|not|non)\s+)\b(?:(?:fully|100%)\s+remote|remote[- ](?:only|first)|work\s+from\s+home|wfh|telecommute|remote\s+(?:role|position|job|work|friendly|possible|option|eligible))\b/iu;

const CARD_TEXT_HYBRID_PHRASE_RE =
  /(?<!\b(?:no|not|non)\s+)\bhybrid\s+(?:role|position|job|work|model|schedule|working|environment|policy|office)\b/iu;

const CARD_TEXT_ONSITE_PHRASE_RE =
  /(?<!\b(?:no|not|non)\s+)\b(?:on[- ]?site|onsite|in[- ]?office)\b/iu;

const BROAD_REGION_NAMES = new Set([
  "europe",
  "emea",
  "americas",
  "north america",
  "south america",
  "latin america",
  "latam",
  "apac",
  "asia",
  "eu",
  "eea",
  "uk",
  "usa",
  "us",
]);

function isKnownPlaceRemainder(
  remainder: string,
  storedPlaces: readonly ParsedPlace[],
): boolean {
  if (!remainder) return false;
  if (
    canonicalCountryName(remainder) !== null ||
    ISO2_TO_COUNTRY.has(remainder) ||
    BROAD_REGION_NAMES.has(remainder)
  ) {
    return true;
  }
  return storedPlaces.some((place) =>
    place.parts.some((part) => part === remainder),
  );
}

/**
 * Work modes stated in `card.text` outside the title and employer lines
 * (standalone badges/segments, labeled mode lines, `<mode> <place>` segments,
 * and explicit work-mode phrases), so work-mode changes appearing only in
 * `card.text` while `locationHint` stays a bare city/country trigger a refresh.
 */
function extractCardTextWorkModes(
  card: ListingCard,
  storedLocation: ParsedLocation,
): Set<StatedWorkMode> {
  const modes = new Set<StatedWorkMode>();
  const titleNorm = normalizeText(card.title);
  const companyNorm = card.companyHint?.trim()
    ? normalizeText(card.companyHint)
    : "";
  for (const rawLine of card.text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const lineNorm = normalizeText(trimmed);
    if (
      !lineNorm ||
      lineNorm === titleNorm ||
      (companyNorm && lineNorm === companyNorm)
    ) {
      continue;
    }
    const line = trimmed.replace(CARD_WORK_MODE_LABEL_RE, "").trim();
    if (!line) continue;
    const lineState: Pick<
      ParsedLocation,
      "hasRemote" | "hasOnsiteOrHybrid" | "modes"
    > = {
      hasRemote: false,
      hasOnsiteOrHybrid: false,
      modes: new Set(),
    };
    const chunks = line
      .replace(/[()]+/gu, " • ")
      .split(/(?:[;•·|/–—]+|\s+-\s+|,)/u);
    for (const rawChunk of chunks) {
      const seg = foldLocationText(rawChunk);
      if (!seg) continue;
      if (WORK_MODE_SEGMENT_RE.test(seg)) {
        recordWorkModeToken(seg, lineState);
        continue;
      }
      if (BROAD_REMOTE_PLACE_RE.test(seg)) {
        lineState.modes.add("remote");
        continue;
      }
      const leadMatch = LEADING_WORK_MODE_RE.exec(seg);
      if (leadMatch) {
        const remainder = seg.slice(leadMatch[0].length).trim();
        if (isKnownPlaceRemainder(remainder, storedLocation.places)) {
          recordWorkModeToken(leadMatch[0], lineState);
          continue;
        }
      }
      const trailMatch = TRAILING_WORK_MODE_RE.exec(seg);
      if (trailMatch) {
        const remainder = seg
          .slice(0, seg.length - trailMatch[0].length)
          .trim();
        if (isKnownPlaceRemainder(remainder, storedLocation.places)) {
          recordWorkModeToken(trailMatch[0], lineState);
        }
      }
    }
    if (CARD_TEXT_REMOTE_PHRASE_RE.test(line)) {
      lineState.modes.add("remote");
    }
    if (CARD_TEXT_HYBRID_PHRASE_RE.test(line)) {
      lineState.modes.add("hybrid");
    }
    // A hybrid schedule note ("Hybrid (2 days in office)") describes hybrid,
    // not a shift to pure on-site work.
    if (
      !lineState.modes.has("hybrid") &&
      CARD_TEXT_ONSITE_PHRASE_RE.test(line)
    ) {
      lineState.modes.add("onsite");
    }
    for (const mode of lineState.modes) modes.add(mode);
  }
  return modes;
}

/**
 * True when every work mode the card names is one the saved posting already
 * had (from its saved location text or saved work modes). A place-only saved
 * location with no saved mode reads as office-based, so a card that now says
 * remote or hybrid is a change, and so is a remote posting whose card now says
 * on-site or hybrid.
 */
function browserCardWorkModesMatch(
  card: Pick<ParsedLocation, "modes">,
  stored: ParsedLocation,
  storedWorkModes: number,
): boolean {
  if (card.modes.size === 0) return true;
  if (storedWorkModes & 8) return true;
  const storedModes = new Set(stored.modes);
  if (storedWorkModes & 1) storedModes.add("remote");
  if (storedWorkModes & 2) storedModes.add("hybrid");
  if (storedWorkModes & 4) storedModes.add("onsite");
  if (storedModes.size === 0) {
    if (stored.places.length === 0) return false;
    return !card.modes.has("remote") && !card.modes.has("hybrid");
  }
  return [...card.modes].every((mode) => storedModes.has(mode));
}

function browserCardLocationMatches(
  cardLocation: string,
  storedLocation: string,
  storedWorkModes: number,
): boolean {
  if (isUnstatedLocation(storedLocation)) return false;
  const card = parseLocation(cardLocation);
  const stored = parseLocation(storedLocation);
  if (!browserCardWorkModesMatch(card, stored, storedWorkModes)) return false;

  if (card.places.length === 0) {
    if (card.isBroadRemote) {
      return (
        (stored.hasRemote || stored.isBroadRemote) && stored.places.length === 0
      );
    }
    if (card.hasRemote) {
      return stored.hasRemote || stored.isBroadRemote;
    }
    if (card.hasOnsiteOrHybrid) {
      return stored.places.length > 0 || stored.hasOnsiteOrHybrid;
    }
    return false;
  }

  if (stored.places.length === 0) {
    return false;
  }

  return card.places.every((cardPlace) =>
    stored.places.some((storedPlace) => placeMatches(cardPlace, storedPlace)),
  );
}

function browserCardTitleMatches(
  cardTitle: string,
  storedTitle: string,
  storedCompany: string,
): boolean {
  const normCard = normalizeText(cardTitle);
  const normStored = normalizeText(storedTitle);
  if (!normCard || !normStored) return false;
  if (normCard === normStored) return true;
  // Boards sometimes append "at <Company>" on listing cards (e.g. "Game Engineer at Spawn").
  const prefix = `${normStored} at `;
  if (normCard.startsWith(prefix) && hasListingName(storedCompany)) {
    const trailingCompany = normCard.slice(prefix.length).trim();
    if (trailingCompany && sameEmployer(storedCompany, trailingCompany)) {
      return true;
    }
  }
  return false;
}

function findJobIdByKnownUrl(
  findByKey: ReturnType<JobStore["sql"]>,
  normalizedUrl: string,
): { job_id: number } | undefined {
  const direct =
    (findByKey.get(`url:${normalizedUrl}`) as { job_id: number } | undefined) ??
    (findByKey.get(`alias:${normalizedUrl}`) as { job_id: number } | undefined);
  if (direct || normalizedUrl.startsWith("www.")) return direct;
  const wwwUrl = `www.${normalizedUrl}`;
  return (
    (findByKey.get(`url:${wwwUrl}`) as { job_id: number } | undefined) ??
    (findByKey.get(`alias:${wwwUrl}`) as { job_id: number } | undefined)
  );
}

function findEvidenceByKnownUrl(
  findEvidence: ReturnType<JobStore["sql"]>,
  normalizedUrl: string,
  sourceId: string,
): { fingerprint: string } | undefined {
  const direct = findEvidence.get(normalizedUrl, sourceId) as
    | { fingerprint: string }
    | undefined;
  if (direct || normalizedUrl.startsWith("www.")) return direct;
  return findEvidence.get(`www.${normalizedUrl}`, sourceId) as
    | { fingerprint: string }
    | undefined;
}

/**
 * True when an LLM-extracted browser-discovery card (whose free-form
 * `description` summary varies slightly across runs) matches an already
 * complete saved posting on every structured identity and material fact
 * (title, employer, location and work mode, stated pay, and open status).
 */
function browserCardMatchesCompleteStoredState(
  card: ListingCard,
  state: StoredJobState,
): boolean {
  if (
    !isBrowserExtractedCard(card) ||
    !state.complete ||
    card.closed ||
    card.searchRejection ||
    card.providerFacts ||
    card.listingText !== undefined
  ) {
    return false;
  }
  if (!browserCardTitleMatches(card.title, state.title, state.company)) {
    return false;
  }
  if (
    card.companyHint?.trim() &&
    !UNSTATED.has(normalizeText(card.companyHint)) &&
    !sameEmployer(state.company, card.companyHint)
  ) {
    return false;
  }
  const storedLocation = parseLocation(state.location);
  if (card.locationHint && !isUnstatedLocation(card.locationHint)) {
    if (
      !browserCardLocationMatches(
        card.locationHint,
        state.location,
        state.workModes,
      )
    ) {
      return false;
    }
  }
  const cardTextModes = extractCardTextWorkModes(card, storedLocation);
  if (
    cardTextModes.size > 0 &&
    !browserCardWorkModesMatch(
      { modes: cardTextModes },
      storedLocation,
      state.workModes,
    )
  ) {
    return false;
  }
  const cardPay = extractCardPay(card.text);
  if (cardPay.length > 0) {
    // Newly stated pay, or a different amount, currency or period.
    const saved = state.salaryText?.trim();
    if (!saved || !cardPayMatchesSavedSalary(cardPay, saved)) return false;
  }
  return true;
}

/**
 * Drops LLM-extracted browser cards from `refreshUrls` when they match an
 * already-complete saved row on every material structured fact (so minor LLM
 * card-summary wording drift does not trigger full re-screening, HTTP 403s,
 * and repeat browser detail reads for unchanged postings).
 */
export function filterUnchangedBrowserRefreshUrls(
  store: JobStore,
  cards: readonly ListingCard[],
  refreshUrls: readonly string[],
): string[] {
  if (refreshUrls.length === 0) return [];
  const cardByUrl = new Map<string, ListingCard>();
  for (const card of cards) {
    if (!cardByUrl.has(card.url)) cardByUrl.set(card.url, card);
  }
  const findByKey = store.sql("SELECT job_id FROM job_keys WHERE key = ?");
  const stateCache = new Map<number, StoredJobState | null>();
  const kept: string[] = [];
  for (const url of refreshUrls) {
    const card = cardByUrl.get(url);
    if (!card || !isBrowserExtractedCard(card)) {
      kept.push(url);
      continue;
    }
    let state: StoredJobState | null = null;
    const normalizedCardUrl = normalizeKnownUrl(card.url);
    const byUrl = findJobIdByKnownUrl(findByKey, normalizedCardUrl);
    if (byUrl) {
      state = loadJobState(store, byUrl.job_id, stateCache);
    }
    if (!state && card.sourceJobId?.trim()) {
      const byId = findByKey.get(
        `id:${card.sourceId}:${card.sourceJobId.trim().toLowerCase()}`,
      ) as { job_id: number } | undefined;
      if (byId) {
        const candidate = loadJobState(store, byId.job_id, stateCache);
        if (
          candidate &&
          (!card.companyHint?.trim() ||
            sameEmployer(candidate.company, card.companyHint))
        ) {
          state = candidate;
        }
      }
    }
    if (!state) {
      state = postingNumberState(
        store,
        {
          url: card.url,
          sourceId: card.sourceId,
          sourceJobId: card.sourceJobId,
          company: card.companyHint ?? card.providerFacts?.company,
        },
        stateCache,
      );
    }
    if (state && browserCardMatchesCompleteStoredState(card, state)) {
      continue;
    }
    kept.push(url);
  }
  return kept;
}

function strongerMatch(
  left: KnownPostingMatch | undefined,
  right: KnownPostingMatch,
): KnownPostingMatch {
  if (!left) return right;
  if (STATUS_PRIORITY[right.status] > STATUS_PRIORITY[left.status]) {
    return right;
  }
  if (
    STATUS_PRIORITY[right.status] === STATUS_PRIORITY[left.status] &&
    left.matchedBy === "company_title" &&
    right.matchedBy !== "company_title"
  ) {
    return right;
  }
  return left;
}

/**
 * The saved job a listing's address joins by the board's posting number (a
 * retitled address of a known posting), with the strongest status when the
 * number ties several saved copies. The same rule the save applies.
 */
function postingNumberState(
  store: JobStore,
  listing: {
    url: string;
    sourceId: string;
    sourceJobId?: string | null | undefined;
    company?: string | null | undefined;
  },
  cache: Map<number, StoredJobState | null>,
): StoredJobState | null {
  let best: StoredJobState | null = null;
  for (const id of store.samePostingNumberJobs({
    url: listing.url,
    sourceId: listing.sourceId,
    sourceJobId: listing.sourceJobId ?? null,
    company: listing.company ?? null,
  })) {
    const state = loadJobState(store, id, cache);
    if (
      state &&
      (!best || STATUS_PRIORITY[state.status] > STATUS_PRIORITY[best.status])
    )
      best = state;
  }
  return best;
}

/**
 * Saved jobs that incoming cards join by the board's posting number, for
 * cards whose own address is not saved yet: a retitled address of a known
 * posting. Read-only.
 */
export function postingNumberKnownCards(
  store: JobStore,
  cards: readonly ListingCard[],
): Map<string, { jobId: number; foundBy: string | null; locked: boolean }> {
  const cache = new Map<number, StoredJobState | null>();
  const known = new Map<
    string,
    { jobId: number; foundBy: string | null; locked: boolean }
  >();
  for (const card of cards) {
    if (known.has(card.url)) continue;
    const state = postingNumberState(
      store,
      {
        url: card.url,
        sourceId: card.sourceId,
        sourceJobId: card.sourceJobId,
        company: card.companyHint ?? card.providerFacts?.company,
      },
      cache,
    );
    if (state)
      known.set(card.url, {
        jobId: state.id,
        foundBy: state.foundBy,
        locked: state.locked,
      });
  }
  return known;
}

interface SourceJobIndex {
  byTitle: Map<string, Array<{ id: number; employer: string }>>;
}

function loadSourceJobIndex(
  store: JobStore,
  sourceId: string,
  cache: Map<string, SourceJobIndex>,
): SourceJobIndex {
  const existing = cache.get(sourceId);
  if (existing) return existing;
  const rows = store
    .sql(
      `SELECT DISTINCT j.id, j.company, j.title
       FROM job_sightings s
       JOIN jobs j ON j.id = s.job_id
       WHERE s.source_id = ?`,
    )
    .all(sourceId) as { id: number; company: string; title: string }[];
  const byTitle = new Map<string, Array<{ id: number; employer: string }>>();
  for (const row of rows) {
    const titleNorm = normalizeText(row.title);
    const rawCompany = normalizeText(row.company);
    const employer = employerName(row.company);
    if (
      titleNorm.length < 4 ||
      UNSTATED.has(titleNorm) ||
      !employer ||
      UNSTATED.has(rawCompany)
    ) {
      continue;
    }
    const list = byTitle.get(titleNorm) ?? [];
    list.push({ id: row.id, employer });
    byTitle.set(titleNorm, list);
  }
  const built: SourceJobIndex = { byTitle };
  cache.set(sourceId, built);
  return built;
}

function cardLineSegments(cardLines: readonly string[]): {
  normalizedLines: Set<string>;
  normalizedEmployers: Set<string>;
} {
  const normalizedLines = new Set<string>();
  const normalizedEmployers = new Set<string>();
  const addSegment = (raw: string) => {
    const norm = normalizeText(raw);
    if (!norm) return;
    normalizedLines.add(norm);
    const emp = employerName(raw);
    if (emp && !UNSTATED.has(norm)) {
      normalizedEmployers.add(emp);
    }
  };
  for (const line of cardLines) {
    addSegment(line);
    for (const part of line.split(/\s*(?:•|·|\||—|–|\s-\s)\s*/u)) {
      if (part.trim()) addSegment(part);
    }
  }
  return { normalizedLines, normalizedEmployers };
}

/**
 * Resolves persisted DB posting status (`applied`, `shortlisted`, `resume`,
 * `hidden`, `saved`) for browser discovery queries by canonical URL,
 * `sourceJobId`, explicit `(company, title)`, or source-scoped visible card
 * lines. Strictly read-only.
 */
export function lookupKnownPostingsInStore(
  store: JobStore,
  queries: readonly KnownPostingQuery[],
): Map<number, KnownPostingMatch> {
  const results = new Map<number, KnownPostingMatch>();
  if (queries.length === 0) return results;

  const findByKey = store.sql("SELECT job_id FROM job_keys WHERE key = ?");
  const findByRoleRange = store.sql(
    "SELECT job_id FROM job_keys WHERE key >= ? AND key < ?",
  );
  const stateCache = new Map<number, StoredJobState | null>();
  const sourceIndexCache = new Map<string, SourceJobIndex>();

  const toMatch = (
    state: StoredJobState,
    matchedBy: KnownPostingMatch["matchedBy"],
  ): KnownPostingMatch => ({
    status: state.status,
    locked: state.locked,
    matchedBy,
    complete: state.complete,
  });

  for (let index = 0; index < queries.length; index += 1) {
    const query = queries[index];
    if (!query) continue;

    // 1. Canonical URL (or proven redirect alias) lookup
    if (query.url?.trim()) {
      const normalizedQueryUrl = normalizeKnownUrl(query.url);
      const hit = findJobIdByKnownUrl(findByKey, normalizedQueryUrl);
      if (hit) {
        const state = loadJobState(store, hit.job_id, stateCache);
        if (state) {
          results.set(index, toMatch(state, "url"));
          continue;
        }
      }
    }

    // 2. Source-scoped job ID lookup
    const sourceId = query.sourceId?.trim();
    const sourceJobId = query.sourceJobId?.trim();
    if (sourceId && sourceJobId) {
      const hit = findByKey.get(
        `id:${sourceId}:${sourceJobId.toLowerCase()}`,
      ) as { job_id: number } | undefined;
      if (hit) {
        const state = loadJobState(store, hit.job_id, stateCache);
        if (
          state &&
          (!query.company?.trim() || sameEmployer(state.company, query.company))
        ) {
          results.set(index, toMatch(state, "source_job_id"));
          continue;
        }
      }
    }

    // 2b. The board's posting number in a retitled address of a saved job
    if (sourceId && query.url?.trim()) {
      const state = postingNumberState(
        store,
        {
          url: query.url,
          sourceId,
          sourceJobId,
          company: query.company,
        },
        stateCache,
      );
      if (state) {
        results.set(index, toMatch(state, "source_job_id"));
        continue;
      }
    }

    // 3. Explicit normalized (company, title) lookup
    if (query.company?.trim() && query.title?.trim()) {
      const prefix = rolePrefix(query.company, query.title);
      if (prefix) {
        const hits = findByRoleRange.all(prefix, roleRangeEnd(prefix)) as {
          job_id: number;
        }[];
        let best: KnownPostingMatch | undefined;
        for (const hit of hits) {
          const state = loadJobState(store, hit.job_id, stateCache);
          if (!state) continue;
          best = strongerMatch(best, toMatch(state, "company_title"));
        }
        if (best) {
          results.set(index, best);
          continue;
        }
      }
    }

    // 4. Card-line normalized (company, title) lookup scoped to this source
    if (sourceId && query.cardLines && query.cardLines.length > 0) {
      const sourceIndex = loadSourceJobIndex(store, sourceId, sourceIndexCache);
      if (sourceIndex.byTitle.size > 0) {
        const { normalizedLines, normalizedEmployers } = cardLineSegments(
          query.cardLines,
        );
        let best: KnownPostingMatch | undefined;
        for (const line of normalizedLines) {
          const candidates = sourceIndex.byTitle.get(line);
          if (!candidates) continue;
          for (const candidate of candidates) {
            if (!normalizedEmployers.has(candidate.employer)) continue;
            const state = loadJobState(store, candidate.id, stateCache);
            if (!state) continue;
            best = strongerMatch(best, toMatch(state, "company_title"));
          }
        }
        if (best) {
          results.set(index, best);
        }
      }
    }
  }

  return results;
}

/**
 * Wraps URL-only and structured DB posting-status lookups into a single
 * `KnownJobUrlLookup` callable without changing shared contracts.
 *
 * The plain URL callback (consumed by code-side omission in `onlyNewJobs`,
 * `search-result-cache`, and `omitKnownListingItems`) returns only URLs
 * already collected earlier in this run plus **locked** DB rows (applied,
 * complete shortlisted/resume/active-app, person-hidden) so unapplied `found`
 * cards still flow to `accept`/`prepareListingCards` for closure detection,
 * genuine edit refreshes, and accurate `seen`/`alreadySaved` counts.
 * Meanwhile `.lookupKnownPostings` surfaces every DB status (including
 * `saved`) so page observations give the search model complete facts.
 */
export function createKnownUrlLookupWithDetails(input: {
  collectedUrls?: (urls: readonly string[]) => readonly string[];
  lookupKnownPostings?: KnownPostingDetailsLookup;
  sourceId?: string;
}): KnownJobUrlLookupWithDetails | undefined {
  const { collectedUrls, lookupKnownPostings, sourceId } = input;
  if (!collectedUrls && !lookupKnownPostings) return undefined;

  const urlLookup: KnownJobUrlLookupWithDetails = async (urls) => {
    if (urls.length === 0) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (url: string) => {
      const key = normalizeKnownUrl(url);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(url);
    };
    if (collectedUrls) {
      for (const url of collectedUrls(urls)) add(url);
    }
    if (lookupKnownPostings) {
      const matches = await lookupKnownPostings(
        urls.map((url) => ({
          url,
          ...(sourceId ? { sourceId } : {}),
        })),
      );
      for (const [index, match] of matches) {
        if (!match.locked) continue;
        const url = urls[index];
        if (url) add(url);
      }
    }
    return out;
  };

  if (lookupKnownPostings) {
    urlLookup.lookupKnownPostings = async (queries) => {
      const matches = new Map(await lookupKnownPostings(queries));
      if (collectedUrls) {
        const unmatchedUrlIndices: number[] = [];
        const unmatchedUrls: string[] = [];
        for (let index = 0; index < queries.length; index += 1) {
          if (matches.has(index)) continue;
          const url = queries[index]?.url?.trim();
          if (!url) continue;
          unmatchedUrlIndices.push(index);
          unmatchedUrls.push(url);
        }
        if (unmatchedUrls.length > 0) {
          const collectedSet = new Set(
            collectedUrls(unmatchedUrls).map(normalizeKnownUrl),
          );
          for (let i = 0; i < unmatchedUrls.length; i += 1) {
            if (collectedSet.has(normalizeKnownUrl(unmatchedUrls[i]!))) {
              matches.set(unmatchedUrlIndices[i]!, {
                status: "saved",
                locked: false,
                matchedBy: "url",
                complete: true,
              });
            }
          }
        }
      }
      return matches;
    };
  }

  return urlLookup;
}

/**
 * Pre-read dedup guard executed before deferring or launching `readInBrowser`.
 *
 * Skips any non-closed card whose persisted DB row is:
 * 1. Locked past `found` (`stage IN ('shortlisted', 'resume', 'applied', 'hidden')`)
 *    or holding an active/terminal application or effective submitted ledger outcome.
 * 2. An already-complete `found` posting whose `v3:` card evidence and stored
 *    record fingerprint are unchanged (and whose apply link needs no follow).
 */
export function partitionBrowserReadCards(
  store: JobStore,
  cards: readonly ListingCard[],
): {
  read: ListingCard[];
  skipped: SkippedBrowserRead[];
} {
  if (cards.length === 0) return { read: [], skipped: [] };

  const findByKey = store.sql("SELECT job_id FROM job_keys WHERE key = ?");
  const findEvidence = store.sql(
    "SELECT fingerprint FROM listing_card_evidence WHERE url = ? AND source_id = ?",
  );
  const stateCache = new Map<number, StoredJobState | null>();
  const read: ListingCard[] = [];
  const skipped: SkippedBrowserRead[] = [];

  for (const card of cards) {
    // Always keep explicitly closed cards so closure retirement runs.
    if (card.closed) {
      read.push(card);
      continue;
    }

    const normalizedUrl = normalizeKnownUrl(card.url);
    let state: StoredJobState | null = null;

    const byUrl = findJobIdByKnownUrl(findByKey, normalizedUrl);
    if (byUrl) {
      state = loadJobState(store, byUrl.job_id, stateCache);
    }

    if (!state && card.sourceJobId?.trim()) {
      const byId = findByKey.get(
        `id:${card.sourceId}:${card.sourceJobId.trim().toLowerCase()}`,
      ) as { job_id: number } | undefined;
      if (byId) {
        const candidate = loadJobState(store, byId.job_id, stateCache);
        if (
          candidate &&
          (!card.companyHint?.trim() ||
            sameEmployer(candidate.company, card.companyHint))
        ) {
          state = candidate;
        }
      }
    }

    if (!state && card.providerFacts?.applyUrl?.trim()) {
      const normalizedApply = normalizeKnownUrl(card.providerFacts.applyUrl);
      if (normalizedApply !== normalizedUrl) {
        const byApply = findByKey.get(`url:${normalizedApply}`) as
          | { job_id: number }
          | undefined;
        if (byApply) {
          const candidate = loadJobState(store, byApply.job_id, stateCache);
          if (
            candidate &&
            normalizeText(candidate.title) === normalizeText(card.title) &&
            sameEmployer(candidate.company, card.providerFacts.company)
          ) {
            state = candidate;
          }
        }
      }
    }

    // A retitled address of a saved posting carries its board number.
    if (!state)
      state = postingNumberState(
        store,
        {
          url: card.url,
          sourceId: card.sourceId,
          sourceJobId: card.sourceJobId,
          company: card.companyHint ?? card.providerFacts?.company,
        },
        stateCache,
      );

    if (!state) {
      read.push(card);
      continue;
    }

    if (state.locked) {
      skipped.push({
        card,
        jobId: state.id,
        foundBy: state.foundBy,
        status: state.status,
        reason: "locked_stage_or_application",
      });
      continue;
    }

    if (state.complete) {
      const prior = findEvidenceByKnownUrl(
        findEvidence,
        normalizedUrl,
        card.sourceId,
      );
      if (prior?.fingerprint.startsWith("v3:")) {
        const prepared = store.prepareListingCards([card]);
        if (prepared.refreshUrls.length === 0) {
          skipped.push({
            card,
            jobId: state.id,
            foundBy: state.foundBy,
            status: state.status,
            reason: "unchanged_v3_evidence",
          });
          continue;
        }
      }
      if (browserCardMatchesCompleteStoredState(card, state)) {
        skipped.push({
          card,
          jobId: state.id,
          foundBy: state.foundBy,
          status: state.status,
          reason: "unchanged_browser_card",
        });
        continue;
      }
    }

    read.push(card);
  }

  return { read, skipped };
}
