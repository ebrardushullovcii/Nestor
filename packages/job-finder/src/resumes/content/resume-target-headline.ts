import { normalizeText } from "../../shared/job-finder-text-and-ids";
import type { CandidateProfile, SavedJob } from "@nestor/contracts";

// A listing title only becomes the resume headline when it reads like a
// role. Board marketing ("FULL TIME: Software Engineer Position - React and
// Rest", "URGENT hiring…"), work-arrangement prefixes ("Remote Senior ..."),
// or a bare single-token product/team prefix ("Langfuse") printed as the
// candidate's headline on an exported PDF are defects.
const BOARD_MARKETING_TITLE_PATTERN =
  /^(?:full|part)[\s-]?time\b|\b(?:urgent|hiring|immediate(?:ly)?|apply|now|position|opening|vacanc(?:y|ies)|wanted|needed|asap)\b|[:!#$]|\d{2,}|\bhr\b|\bper\s+(?:hour|year)\b/iu;

const POLLUTED_JOB_TITLE_PATTERN =
  /^(?:full|part)[\s-]?time\b|\b(?:urgent|hiring|immediate(?:ly)?|apply|now|position|opening|vacanc(?:y|ies)|wanted|needed|asap)\b|[:!|#()[\]]|\$|\d{2,}|\bhr\b|\bper\s+(?:hour|year)\b/iu;

const WORK_ARRANGEMENT_PREFIX_PATTERN =
  /^(?:remote|hybrid|on[\s-]?site|freelance)(?:\s*[-–—|/:,]\s*|\s+|$)/iu;

const WORK_ARRANGEMENT_SUFFIX_PATTERN =
  /(?:\s*[-–—|/:,]\s*|\s+)(?:remote|hybrid|on[\s-]?site|freelance)$/iu;

function stripWorkArrangementQualifiers(value: string): string {
  let current = value.replace(/\s+/gu, " ").trim();
  let previous = "";
  while (current && current !== previous) {
    previous = current;
    current = current
      .replace(WORK_ARRANGEMENT_PREFIX_PATTERN, "")
      .replace(WORK_ARRANGEMENT_SUFFIX_PATTERN, "")
      .replace(/^[\s\-–—|/:,]+|[\s\-–—|/:,]+$/gu, "")
      .replace(/\s+/gu, " ")
      .trim();
  }
  return current;
}

function looksLikeCleanRoleTitle(title: string): boolean {
  const trimmed = title.trim();
  const words = trimmed.split(/\s+/u).filter(Boolean);
  return (
    trimmed.length >= 3 &&
    trimmed.length <= 60 &&
    words.length >= 2 &&
    words.length <= 7 &&
    !POLLUTED_JOB_TITLE_PATTERN.test(trimmed) &&
    !WORK_ARRANGEMENT_PREFIX_PATTERN.test(trimmed) &&
    !WORK_ARRANGEMENT_SUFFIX_PATTERN.test(trimmed)
  );
}

function matchesJobMetadataLabel(
  segment: string,
  context?: {
    company?: string | null;
    team?: string | null;
    department?: string | null;
    location?: string | null;
  },
): boolean {
  if (!context) return false;
  const normalizedSegment = normalizeText(segment);
  if (!normalizedSegment) return false;
  const company = context.company ? normalizeText(context.company) : "";
  const metadata = [
    company,
    context.team ? normalizeText(context.team) : "",
    context.department ? normalizeText(context.department) : "",
    context.location ? normalizeText(context.location) : "",
  ].filter((entry) => entry.length >= 2);
  return metadata.some(
    (label) =>
      normalizedSegment === label ||
      (company.length >= 2 &&
        label === company &&
        normalizedSegment.startsWith(`${company} `)),
  );
}

/**
 * Extracts a clean initial role title from a job posting title, stripping
 * parenthetical markers and leading/trailing work-arrangement words and
 * choosing the role segment rather than a leading product/team/company prefix.
 */
export function extractCleanRoleTitle(
  jobTitle: string,
  context?: {
    company?: string | null;
    team?: string | null;
    department?: string | null;
    location?: string | null;
  },
): string | null {
  const trimmed = jobTitle.trim();
  if (!trimmed || BOARD_MARKETING_TITLE_PATTERN.test(trimmed)) {
    return null;
  }
  const withoutParens = trimmed
    .replace(/\([^)]*\)|\[[^\]]*\]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const segments = withoutParens
    .split(/\s+[-–—|]\s+/u)
    .map((segment) => stripWorkArrangementQualifiers(segment))
    .filter(Boolean);
  const cleanSegments = segments.filter((segment) =>
    looksLikeCleanRoleTitle(segment),
  );
  if (cleanSegments.length === 0) {
    return null;
  }
  const nonMetadata = cleanSegments.filter(
    (segment) => !matchesJobMetadataLabel(segment, context),
  );
  return nonMetadata[0] ?? cleanSegments[0] ?? null;
}

// The headline names who the candidate is, not what the posting is called.
// Two HR graders, a coach and a UX auditor independently flagged posting
// titles in the identity block as seniority or function misrepresentation
// ("Staff Software Development Engineer SDM" for a senior engineer, an
// employer's team name bolted on). The per-job policy in Resume approaches
// can still opt into a tailored headline explicitly.
export function buildJobTargetedHeadline(
  profile: CandidateProfile,
  job: SavedJob,
): string | null {
  const ownHeadline = profile.headline?.trim();
  if (ownHeadline) {
    return ownHeadline;
  }

  return extractCleanRoleTitle(job.title, job);
}
