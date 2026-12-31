import { URL as NodeURL } from "node:url";

const UUID_DASHED_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const UUID_COMPACT_RE = /^[0-9a-f]{32}$/iu;
const NUMERIC_REQ_ID_RE = /^\d{5,}$/u;
const SLUG_NUMERIC_SUFFIX_RE = /-(\d{5,})$/u;
const SLUG_NUMERIC_PREFIX_RE = /^(\d{5,})-/u;
// A code after an underscore keeps its own separator: Workday writes
// `Title_R-060671` and its source reports `R-060671`.
const EXPLICIT_REQ_CODE_EXTRACT_RE =
  /(?:^|[_-])((?:jr|req|job)[_-]?\d{2,}(?:-\d+)?)$|^(r[_-]?\d{3,}(?:-\d+)?)$|_([a-z]{1,4}-?\d{4,}(?:-\d+)?)$/iu;

const CANONICAL_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);

const EXPLICIT_ATS_QUERY_PARAMS = new Set([
  "ashby_jid",
  "gh_jid",
  "req_id",
  "reqid",
  "requisition_id",
  "requisitionid",
]);

const POSTING_ID_QUERY_PARAMS = new Set([
  ...EXPLICIT_ATS_QUERY_PARAMS,
  "jid",
  "job_id",
  "jobid",
  "opening_id",
  "openingid",
  "opportunity_id",
  "opportunityid",
  "position_id",
  "positionid",
  "posting_id",
  "postingid",
  "vacancy_id",
  "vacancyid",
]);

const POSTING_CONTAINER_SEGMENTS = new Set([
  "career",
  "careers",
  "j",
  "job",
  "jobs",
  "o",
  "opening",
  "openings",
  "p",
  "position",
  "positions",
  "posting",
  "postings",
  "req",
  "reqs",
  "requisition",
  "requisitions",
  "role",
  "roles",
  "v",
  "vacancies",
  "vacancy",
]);

const REQUISITION_EMPLOYER_SUFFIXES = new Set([
  "ab",
  "ag",
  "ai",
  "aps",
  "as",
  "asa",
  "bv",
  "careers",
  "co",
  "company",
  "corp",
  "corporation",
  "digital",
  "global",
  "gmbh",
  "group",
  "hiring",
  "holding",
  "holdings",
  "hq",
  "inc",
  "incorporated",
  "international",
  "jobs",
  "kg",
  "labs",
  "limited",
  "llc",
  "llp",
  "ltd",
  "nv",
  "oy",
  "oyj",
  "partners",
  "plc",
  "pty",
  "recruiting",
  "research",
  "sa",
  "sarl",
  "sas",
  "se",
  "services",
  "sl",
  "software",
  "solutions",
  "sourcing",
  "spa",
  "srl",
  "studio",
  "studios",
  "systems",
  "talent",
  "team",
  "tech",
  "technologies",
  "ug",
  "ventures",
]);

const UNSTATED_EMPLOYERS = new Set([
  "company not stated",
  "company not stated on card",
]);

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim();
}

function isCalendarDate(year: number, month: number, day: number): boolean {
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
  );
}

/**
 * True when digits at the end or start of a title slug read as a date of
 * this era (`deadline-301126`, `-20261130`): a deadline or publication day
 * that several openings of one employer share. Two-digit years count from
 * 2015 to 2035, so most six-digit posting numbers still read as numbers.
 */
function readsAsDate(digits: string): boolean {
  const part = (from: number, to: number) => Number(digits.slice(from, to));
  const recent = (year: number) => year >= 2015 && year <= 2035;
  const dated = (year: number, month: number, day: number) =>
    recent(year) && isCalendarDate(year, month, day);
  if (digits.length === 6)
    return (
      dated(2000 + part(4, 6), part(2, 4), part(0, 2)) ||
      dated(2000 + part(4, 6), part(0, 2), part(2, 4)) ||
      dated(2000 + part(0, 2), part(2, 4), part(4, 6))
    );
  if (digits.length === 8)
    return (
      dated(part(0, 4), part(4, 6), part(6, 8)) ||
      dated(part(4, 8), part(2, 4), part(0, 2)) ||
      dated(part(4, 8), part(0, 2), part(2, 4))
    );
  return false;
}

/** The posting number at the end or start of a title slug, unless it is a date. */
function slugNumber(leaf: string): string | null {
  const id =
    SLUG_NUMERIC_SUFFIX_RE.exec(leaf)?.[1] ??
    SLUG_NUMERIC_PREFIX_RE.exec(leaf)?.[1];
  return id && !readsAsDate(id) ? id : null;
}

function formatCanonicalUuid(compactHex: string): string {
  const lower = compactHex.toLowerCase();
  return `${lower.slice(0, 8)}-${lower.slice(8, 12)}-${lower.slice(12, 16)}-${lower.slice(16, 20)}-${lower.slice(20)}`;
}

/** A requisition code spelled out in the text, such as `JR102884`. */
function explicitCode(text: string): string | null {
  const codeMatch = EXPLICIT_REQ_CODE_EXTRACT_RE.exec(text);
  const code = codeMatch?.[1] ?? codeMatch?.[2] ?? codeMatch?.[3];
  return code ? code.toLowerCase() : null;
}

/**
 * Normalizes a standalone requisition/posting identifier (UUID, 5+ digit
 * numeric ID, or explicit requisition code such as `JR102884` / `REQ-1234`).
 */
export function normalizeRequisitionId(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (UUID_DASHED_RE.test(trimmed)) return trimmed.toLowerCase();
  if (
    UUID_COMPACT_RE.test(trimmed) &&
    /[a-f]/iu.test(trimmed) &&
    /\d/u.test(trimmed)
  ) {
    return formatCanonicalUuid(trimmed);
  }
  if (NUMERIC_REQ_ID_RE.test(trimmed)) return trimmed;
  return explicitCode(trimmed);
}

interface ExtractedUrlRequisitionId {
  id: string;
  /** True when read from an explicit ATS query parameter like `gh_jid` or `ashby_jid`. */
  explicitAtsParam: boolean;
  /** True when the URL sits under a `/career` or `/careers` path. */
  hasCareersPath: boolean;
}

function queryRequisitionId(
  parsed: URL,
): Pick<ExtractedUrlRequisitionId, "id" | "explicitAtsParam"> | null {
  // Query parameters (e.g. `careers.nebius.com/?gh_jid=5076472101`).
  if (parsed.search) {
    for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
      const key = rawKey.toLowerCase();
      if (!POSTING_ID_QUERY_PARAMS.has(key)) continue;
      const id = normalizeRequisitionId(rawValue);
      if (id) {
        return {
          id,
          explicitAtsParam: EXPLICIT_ATS_QUERY_PARAMS.has(key),
        };
      }
    }
  }
  return null;
}

/** Path segments without a trailing `/apply`, `/application` or `/confirmation`. */
function withoutFormTail(rawSegments: readonly string[]): string[] {
  const segments = [...rawSegments];
  if (
    segments.length >= 3 &&
    CANONICAL_TAIL_SEGMENTS.has(segments.at(-1)!.toLowerCase())
  ) {
    const prev = segments.at(-2)!;
    if (
      normalizeRequisitionId(prev) !== null ||
      SLUG_NUMERIC_SUFFIX_RE.test(prev) ||
      SLUG_NUMERIC_PREFIX_RE.test(prev)
    ) {
      segments.pop();
    }
  }
  return segments;
}

/** The posting ID in a path; the last segment, or the one before `/apply`. */
function pathRequisitionId(rawSegments: readonly string[]): string | null {
  const segments = withoutFormTail(rawSegments);
  const leaf = segments.at(-1);
  if (!leaf || segments.length < 2) return null;

  // UUID leaf (e.g. `linear.app/careers/<uuid>` or `jobs.ashbyhq.com/linear/<uuid>`).
  if (
    UUID_DASHED_RE.test(leaf) ||
    (UUID_COMPACT_RE.test(leaf) && /[a-f]/iu.test(leaf) && /\d/u.test(leaf))
  ) {
    return normalizeRequisitionId(leaf)!;
  }

  // Explicit requisition code (e.g. Workday `Software-Engineer_JR102884`).
  const code = explicitCode(leaf);
  if (code) return code;

  // Pure numeric posting ID leaf (e.g. `/vercel/jobs/6231864004`).
  if (NUMERIC_REQ_ID_RE.test(leaf)) {
    return leaf;
  }

  // Slug containing a numeric ID under a posting/careers container
  // (e.g. `/careers/account-executive-commercial-6231864004` or `/jobs/4420223-engineer`).
  const parent = segments.at(-2)?.toLowerCase();
  const grandParent = segments.at(-3)?.toLowerCase();
  if (
    (parent && POSTING_CONTAINER_SEGMENTS.has(parent)) ||
    (grandParent && POSTING_CONTAINER_SEGMENTS.has(grandParent))
  ) {
    const slugId = slugNumber(leaf);
    if (slugId) {
      return slugId;
    }
  }

  return null;
}

/**
 * Extracts a canonical requisition/posting ID from a listing or apply URL:
 * query parameters (`gh_jid`, `ashby_jid`, `job_id`, `req_id`, etc.), UUID
 * segments, numeric `/jobs/<id>` or `/careers/<slug>-<id>` IDs, and explicit
 * requisition codes.
 */
export function extractUrlRequisitionId(
  rawUrl: string,
): ExtractedUrlRequisitionId | null {
  const parsed = NodeURL.parse(rawUrl.trim());
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return null;
  }
  const rawSegments = parsed.pathname.split("/").filter(Boolean);
  const lowerSegments = rawSegments.map((segment) => segment.toLowerCase());
  const hasCareersPath = lowerSegments.some(
    (segment) => segment === "career" || segment === "careers",
  );

  const fromQuery = queryRequisitionId(parsed);
  if (fromQuery) return { ...fromQuery, hasCareersPath };
  const id = pathRequisitionId(rawSegments);
  return id ? { id, explicitAtsParam: false, hasCareersPath } : null;
}

/**
 * Digits at the end or start of the address's last title slug that the
 * reading above does not return as its number: a date, or the digits of a
 * code such as `_R-060671`. An earlier reading saved them as requisition
 * numbers.
 */
export function unreadSlugNumbers(rawUrl: string): string[] {
  const parsed = NodeURL.parse(rawUrl.trim());
  if (!parsed) return [];
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (
    segments.length >= 3 &&
    CANONICAL_TAIL_SEGMENTS.has(segments.at(-1)!.toLowerCase())
  )
    segments.pop();
  const leaf = segments.at(-1);
  if (!leaf || segments.length < 2) return [];
  const read = extractUrlRequisitionId(rawUrl)?.id;
  return [
    SLUG_NUMERIC_SUFFIX_RE.exec(leaf)?.[1],
    SLUG_NUMERIC_PREFIX_RE.exec(leaf)?.[1],
  ].filter((id): id is string => Boolean(id) && id !== read);
}

/**
 * Strips recruiting qualifiers (`" - Sourcing"`, `" | Careers"`) and trailing
 * corporate/group descriptors (`Group`, `Inc`, `Holdings`, `Labs`, etc.) for
 * comparing employer names that already share an identical requisition ID.
 */
function requisitionEmployerCore(company: string): string {
  const withoutQualifier = company.replace(/\s+[-–—|]\s+[^-–—|]+$/u, "").trim();
  const words = normalizeText(withoutQualifier || company)
    .split(" ")
    .filter(Boolean);
  while (words.length > 1 && REQUISITION_EMPLOYER_SUFFIXES.has(words.at(-1)!)) {
    words.pop();
  }
  return words.join(" ");
}

/**
 * A UUID names one posting anywhere. Numbers and codes such as `12345`,
 * `R12345` or `JR-1001` are counted per employer or ATS tenant, so different
 * employers reuse them.
 */
function isGlobalRequisitionId(id: string): boolean {
  return UUID_DASHED_RE.test(id);
}

/**
 * A board can call its own directory /careers/ and use its own numbers
 * there. Outside an employer or ATS listing, the path alone only identifies
 * a posting if it carries a UUID.
 */
export function namesEmployerRequisition(
  extracted: ExtractedUrlRequisitionId,
  employerListing: boolean,
): boolean {
  return (
    employerListing ||
    extracted.explicitAtsParam ||
    (extracted.hasCareersPath && isGlobalRequisitionId(extracted.id))
  );
}

/**
 * True when two employer names can own the same requisition ID across domains
 * (e.g. `"Nebius"` vs `"Nebius Group"`, `"RD Station"` vs `"RD Station - Sourcing"`,
 * `"Vercel"` vs `"Vercel Inc."`), while keeping unrelated employers distinct.
 *
 * Only a UUID says which posting it is on its own. A number or code is shared
 * only by the same employer name: a missing employer or a longer name that
 * merely starts with the other leaves its owner unknown.
 */
export function compatibleRequisitionEmployer(
  left: string,
  right: string,
  reqId: string,
): boolean {
  const global = isGlobalRequisitionId(reqId);
  const rawA = normalizeText(left);
  const rawB = normalizeText(right);
  if (
    !rawA ||
    !rawB ||
    UNSTATED_EMPLOYERS.has(rawA) ||
    UNSTATED_EMPLOYERS.has(rawB)
  ) {
    return global;
  }
  if (rawA === rawB) return true;
  const coreA = requisitionEmployerCore(left);
  const coreB = requisitionEmployerCore(right);
  if (!coreA || !coreB) return false;
  if (coreA === coreB) return true;
  const compactA = coreA.replace(/\s+/gu, "");
  const compactB = coreB.replace(/\s+/gu, "");
  if (compactA === compactB) return true;
  if (!global) return false;
  // Whole-word prefix match for corporate/recruiting suffixes that weren't
  // in the suffix table (e.g. "Nebius" vs "Nebius Cloud" or "RD Station" vs "RD Station Brasil").
  const wordsA = coreA.split(" ");
  const wordsB = coreB.split(" ");
  const [shorter, longer] =
    wordsA.length <= wordsB.length ? [wordsA, wordsB] : [wordsB, wordsA];
  const shorterText = shorter.join(" ");
  if (
    (shorter.length >= 2 || shorterText.length >= 4) &&
    shorter.every((word, index) => longer[index] === word)
  ) {
    return true;
  }
  return false;
}

interface RequisitionIdentity {
  /** Every requisition ID seen on the posting's listings and forms. */
  requisitionIds: ReadonlySet<string>;
  /** IDs read from the posting's own listing pages. */
  listingRequisitionIds: ReadonlySet<string>;
  /** IDs read from the pages its listings link to for applying. */
  formRequisitionIds: ReadonlySet<string>;
}

/** The IDs of the posting's own pages: its listings, source and employer facts, not only a form it links to. */
function ownRequisitionIds(posting: RequisitionIdentity): Set<string> {
  const own = new Set(posting.listingRequisitionIds);
  for (const id of posting.requisitionIds)
    if (!posting.formRequisitionIds.has(id)) own.add(id);
  return own;
}

function intersects(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  for (const id of left) if (right.has(id)) return true;
  return false;
}

/**
 * True when two postings carry requisition IDs that cannot be one posting
 * (e.g. EU vs US regional Ashby UUIDs with identical titles).
 *
 * A form's ID names the form. Several postings can link to one numbered
 * intake form, so a shared form ID does not join postings whose own pages
 * carry different IDs. A page's own ID still matches the form another
 * listing links to, so a careers page joins the ATS posting it applies on.
 */
export function requisitionIdsConflict(
  left: RequisitionIdentity,
  right: RequisitionIdentity,
): boolean {
  if (!left.requisitionIds.size || !right.requisitionIds.size) return false;
  const ownLeft = ownRequisitionIds(left);
  const ownRight = ownRequisitionIds(right);
  if (ownLeft.size && ownRight.size)
    return !(
      intersects(ownLeft, right.requisitionIds) ||
      intersects(ownRight, left.requisitionIds)
    );
  return !intersects(left.requisitionIds, right.requisitionIds);
}

/** Key prefix for indexed requisition ID lookups in `job_keys`. */
export const requisitionKeyPrefix = (reqId: string) => `req:${reqId}|`;

/** Exclusive range upper bound for `req:<reqId>|` scans ("|" is followed by "}"). */
export const requisitionKeyRangeEnd = (reqId: string) => `req:${reqId}}`;
