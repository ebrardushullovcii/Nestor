import { URL as NodeURL } from "node:url";

const UUID_DASHED_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const UUID_COMPACT_RE = /^[0-9a-f]{32}$/iu;
const NUMERIC_REQ_ID_RE = /^\d{5,}$/u;
const SLUG_NUMERIC_SUFFIX_RE = /-(\d{5,})$/u;
const SLUG_NUMERIC_PREFIX_RE = /^(\d{5,})-/u;
const EXPLICIT_REQ_CODE_EXTRACT_RE =
  /(?:^|[_-])((?:jr|req|job)[_-]?\d{2,}(?:-\d+)?)$|^(r[_-]?\d{3,}(?:-\d+)?)$|_([a-z]{1,4}\d{4,}(?:-\d+)?)$/iu;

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

function formatCanonicalUuid(compactHex: string): string {
  const lower = compactHex.toLowerCase();
  return `${lower.slice(0, 8)}-${lower.slice(8, 12)}-${lower.slice(12, 16)}-${lower.slice(16, 20)}-${lower.slice(20)}`;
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
  const codeMatch = EXPLICIT_REQ_CODE_EXTRACT_RE.exec(trimmed);
  const code = codeMatch?.[1] ?? codeMatch?.[2] ?? codeMatch?.[3];
  if (code) return code.toLowerCase();
  return null;
}

export interface ExtractedUrlRequisitionId {
  id: string;
  /** True when read from an explicit ATS query parameter like `gh_jid` or `ashby_jid`. */
  explicitAtsParam: boolean;
  /** True when the URL sits under a `/career` or `/careers` path. */
  hasCareersPath: boolean;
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
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return null;
  }
  const rawSegments = parsed.pathname.split("/").filter(Boolean);
  const lowerSegments = rawSegments.map((segment) => segment.toLowerCase());
  const hasCareersPath = lowerSegments.some(
    (segment) => segment === "career" || segment === "careers",
  );

  // 1. Query parameters (e.g. `careers.nebius.com/?gh_jid=5076472101`).
  if (parsed.search) {
    for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
      const key = rawKey.toLowerCase();
      if (!POSTING_ID_QUERY_PARAMS.has(key)) continue;
      const id = normalizeRequisitionId(rawValue);
      if (id) {
        return {
          id,
          explicitAtsParam: EXPLICIT_ATS_QUERY_PARAMS.has(key),
          hasCareersPath,
        };
      }
    }
  }

  // 2. Path segments (stripping trailing `/apply`, `/application`, `/confirmation`).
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
  const leaf = segments.at(-1);
  if (!leaf || segments.length < 2) return null;

  // UUID leaf (e.g. `linear.app/careers/<uuid>` or `jobs.ashbyhq.com/linear/<uuid>`).
  if (
    UUID_DASHED_RE.test(leaf) ||
    (UUID_COMPACT_RE.test(leaf) && /[a-f]/iu.test(leaf) && /\d/u.test(leaf))
  ) {
    return {
      id: normalizeRequisitionId(leaf)!,
      explicitAtsParam: false,
      hasCareersPath,
    };
  }

  // Explicit requisition code (e.g. Workday `Software-Engineer_JR102884`).
  const codeMatch = EXPLICIT_REQ_CODE_EXTRACT_RE.exec(leaf);
  const code = codeMatch?.[1] ?? codeMatch?.[2] ?? codeMatch?.[3];
  if (code) {
    return {
      id: code.toLowerCase(),
      explicitAtsParam: false,
      hasCareersPath,
    };
  }

  // Pure numeric posting ID leaf (e.g. `/vercel/jobs/6231864004`).
  if (NUMERIC_REQ_ID_RE.test(leaf)) {
    return {
      id: leaf,
      explicitAtsParam: false,
      hasCareersPath,
    };
  }

  // Slug containing a numeric ID under a posting/careers container
  // (e.g. `/careers/account-executive-commercial-6231864004` or `/jobs/4420223-engineer`).
  const parent = segments.at(-2)?.toLowerCase();
  const grandParent = segments.at(-3)?.toLowerCase();
  if (
    (parent && POSTING_CONTAINER_SEGMENTS.has(parent)) ||
    (grandParent && POSTING_CONTAINER_SEGMENTS.has(grandParent))
  ) {
    const slugId =
      SLUG_NUMERIC_SUFFIX_RE.exec(leaf)?.[1] ??
      SLUG_NUMERIC_PREFIX_RE.exec(leaf)?.[1];
    if (slugId) {
      return {
        id: slugId,
        explicitAtsParam: false,
        hasCareersPath,
      };
    }
  }

  return null;
}

/**
 * Strips recruiting qualifiers (`" - Sourcing"`, `" | Careers"`) and trailing
 * corporate/group descriptors (`Group`, `Inc`, `Holdings`, `Labs`, etc.) for
 * comparing employer names that already share an identical requisition ID.
 */
export function requisitionEmployerCore(company: string): string {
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
 * True when two employer names can own the same requisition ID across domains
 * (e.g. `"Nebius"` vs `"Nebius Group"`, `"RD Station"` vs `"RD Station - Sourcing"`,
 * `"Vercel"` vs `"Vercel Inc."`), while keeping unrelated employers distinct.
 */
export function compatibleRequisitionEmployer(
  left: string,
  right: string,
): boolean {
  const rawA = normalizeText(left);
  const rawB = normalizeText(right);
  if (
    !rawA ||
    !rawB ||
    UNSTATED_EMPLOYERS.has(rawA) ||
    UNSTATED_EMPLOYERS.has(rawB)
  ) {
    return true;
  }
  if (rawA === rawB) return true;
  const coreA = requisitionEmployerCore(left);
  const coreB = requisitionEmployerCore(right);
  if (!coreA || !coreB) return false;
  if (coreA === coreB) return true;
  const compactA = coreA.replace(/\s+/gu, "");
  const compactB = coreB.replace(/\s+/gu, "");
  if (compactA === compactB) return true;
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

/**
 * True when both postings carry non-empty employer requisition IDs that share
 * no common ID (e.g. EU vs US regional Ashby UUIDs with identical titles).
 */
export function requisitionIdsConflict(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (!left.size || !right.size) return false;
  for (const id of left) {
    if (right.has(id)) return false;
  }
  return true;
}

/** Key prefix for indexed requisition ID lookups in `job_keys`. */
export const requisitionKeyPrefix = (reqId: string) => `req:${reqId}|`;

/** Exclusive range upper bound for `req:<reqId>|` scans ("|" is followed by "}"). */
export const requisitionKeyRangeEnd = (reqId: string) => `req:${reqId}}`;
