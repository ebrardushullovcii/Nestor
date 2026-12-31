import { URL as NodeURL } from "node:url";

export const UUID_SEGMENT =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

const POSTING_CONTAINER_SEGMENTS = new Set([
  "job",
  "jobs",
  "posting",
  "postings",
  "position",
  "positions",
  "opening",
  "openings",
  "vacancy",
  "vacancies",
  "requisition",
  "requisitions",
  "req",
  "reqs",
  "role",
  "roles",
  "p",
  "j",
  "o",
  "v",
]);

/**
 * Generic form and intake containers. An agency or recruiter can send many
 * employers' candidates through one `/forms/<UUID>` or `/intake/<UUID>`, so
 * a UUID directly under one names the form, not an employer's opening.
 */
const GENERIC_FORM_CONTAINER_SEGMENTS = new Set([
  "form",
  "forms",
  "intake",
  "intakes",
  "survey",
  "surveys",
  "questionnaire",
  "questionnaires",
  "apply",
  "application",
  "applications",
  "submit",
  "submission",
  "submissions",
  "portal",
  "portals",
]);

const UNIQUE_POSTING_ID_PARAMS = new Set([
  "ashby_jid",
  "gh_jid",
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
  "req_id",
  "reqid",
  "requisition_id",
  "requisitionid",
  "signup_job_id",
  "vacancy_id",
  "vacancyid",
]);

const EXPLICIT_REQUISITION_CODE_RE =
  /(?:^|[_-])(?:jr|req|job)[_-]?\d{2,}(?:-\d+)?$|^r[_-]?\d{3,}(?:-\d+)?$|_[a-z]{1,4}\d{4,}(?:-\d+)?$/iu;

function isStrongPostingIdSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d{3,}$/u.test(segment)) return true;
  if (/^\d{4,}-/u.test(segment)) return true;
  const hexLead = /^([0-9a-f]{8,})(?:-|$)/iu.exec(segment)?.[1];
  if (
    hexLead &&
    (hexLead.length >= 10 || (/[a-f]/iu.test(hexLead) && /\d/u.test(hexLead)))
  ) {
    return true;
  }
  if (EXPLICIT_REQUISITION_CODE_RE.test(segment)) return true;
  return false;
}

/** An earlier path segment names a requisition (`/jobs/7776635/forms/...`). */
function hasRequisitionContext(segments: readonly string[]): boolean {
  return segments.some(
    (segment, index) =>
      EXPLICIT_REQUISITION_CODE_RE.test(segment) ||
      (index > 0 &&
        POSTING_CONTAINER_SEGMENTS.has(segments[index - 1]!.toLowerCase()) &&
        isStrongPostingIdSegment(segment)),
  );
}

/** The last path segment alone names one posting. */
function hasPostingPath(segments: readonly string[]): boolean {
  const leaf = segments.at(-1);
  if (leaf && segments.length >= 2) {
    const parent = segments.at(-2)!.toLowerCase();
    if (GENERIC_FORM_CONTAINER_SEGMENTS.has(parent)) {
      if (
        UUID_SEGMENT.test(leaf) &&
        hasRequisitionContext(segments.slice(0, -2))
      ) {
        return true;
      }
      if (EXPLICIT_REQUISITION_CODE_RE.test(leaf)) return true;
      return false;
    }
    if (UUID_SEGMENT.test(leaf)) return true;
    if (EXPLICIT_REQUISITION_CODE_RE.test(leaf)) return true;
    if (isStrongPostingIdSegment(leaf)) {
      const grandParent = segments.at(-3)?.toLowerCase();
      if (
        POSTING_CONTAINER_SEGMENTS.has(parent) ||
        (grandParent && POSTING_CONTAINER_SEGMENTS.has(grandParent))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * True when a normalized destination URL structurally carries a unique
 * requisition/posting identifier (UUID leaf, posting container + strong ID
 * leaf such as `/jobs/7776635`, `/p/<hex-id>-slug`, Workday `_JR102884`, or an
 * explicit unique posting-ID query parameter). Shared or regional portals such
 * as `/apply/europe` or `/intake/shared-42` return false, and so does a UUID
 * directly under a generic form container (`/forms/<UUID>`, `/intake/<UUID>`)
 * unless the path or query also names a requisition.
 */
export function hasUniquePostingTargetWithCheck(
  target: string,
  isNonPostingApplyParsed: (parsed: URL) => boolean,
): boolean {
  const parsed = NodeURL.parse(`https://${target}`);
  if (!parsed || isNonPostingApplyParsed(parsed)) return false;
  if (parsed.search) {
    for (const [rawKey, rawValue] of parsed.searchParams.entries()) {
      if (!UNIQUE_POSTING_ID_PARAMS.has(rawKey.toLowerCase())) continue;
      const value = rawValue.trim();
      if (value && isStrongPostingIdSegment(value)) return true;
    }
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  return hasPostingPath(segments);
}

/**
 * True when a URL path segment carries an actual posting/requisition
 * identifier (UUID, numeric ID, or alphanumeric/hyphen/underscore requisition
 * ID containing digits) rather than a plain route word like `openings`.
 */
export function hasPostingIdentifierSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d+$/u.test(segment)) return true;
  if (/^[a-z0-9][a-z0-9_-]*$/iu.test(segment) && /\d/u.test(segment)) {
    if (/^(?:v\d{1,2}|step[_-]?\d+|page[_-]?\d+)$/iu.test(segment)) {
      return false;
    }
    return true;
  }
  return false;
}
