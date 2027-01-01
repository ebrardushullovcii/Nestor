import {
  type ResumeImportFieldCandidate,
  type CandidateProfile,
  normalizePublicLinkUrl,
} from "@nestor/contracts";
import { normalizeLinkForComparison } from "./resume-import-link-comparison";
import { isObject } from "../workflow/resume-import-common";
import { candidateScore } from "../adjudication/resume-import-candidate-scoring";

export const DUPLICATE_LINK_REASON = "duplicate_link_candidate";

const PROJECT_URL_KEYS = ["projectUrl", "repositoryUrl", "caseStudyUrl"];

/** The comparable URL of a link record suggestion, if it has one. */
export function linkRecordUrl(
  candidate: ResumeImportFieldCandidate,
): string | null {
  if (candidate.target.section !== "link") return null;
  return normalizeLinkForComparison(
    isObject(candidate.value) ? candidate.value.url : candidate.value,
  );
}

function projectUrlsOf(value: unknown): string[] {
  if (!isObject(value)) return [];
  return PROJECT_URL_KEYS.flatMap((key) => {
    const url = normalizeLinkForComparison(value[key]);
    return url ? [url] : [];
  });
}

/** Every URL a saved project already shows, so a link never repeats one. */
export function savedProjectUrls(profile: CandidateProfile): Set<string> {
  return new Set(profile.projects.flatMap((project) => projectUrlsOf(project)));
}

const GENERIC_LINK_KEYS = new Set(["portfolioUrl", "personalWebsiteUrl"]);

const NAMED_LINK_KEYS = ["linkedinUrl", "githubUrl"] as const;

export function normalizeContactLinkCandidate(
  candidate: ResumeImportFieldCandidate,
): ResumeImportFieldCandidate {
  if (
    candidate.target.section !== "contact" ||
    ![...NAMED_LINK_KEYS, ...GENERIC_LINK_KEYS].includes(
      candidate.target.key,
    ) ||
    typeof candidate.value !== "string"
  )
    return candidate;
  const value = normalizePublicLinkUrl(candidate.value);
  return { ...candidate, value, normalizedValue: value, valuePreview: value };
}

/**
 * The model sometimes copies the GitHub or LinkedIn address into the generic
 * portfolio or personal-website slot as well, so Profile > Links showed the
 * same URL under two labels. A generic link that matches a named link, either
 * one already saved or one proposed in the same run, is not a second link.
 */
export function isDuplicateLinkCandidate(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
  candidates: readonly ResumeImportFieldCandidate[],
): boolean {
  if (candidate.target.section === "link") {
    return isDuplicateLinkRecordCandidate(candidate, candidates);
  }
  if (
    candidate.target.section !== "contact" ||
    !GENERIC_LINK_KEYS.has(candidate.target.key)
  ) {
    return false;
  }
  const value = normalizeLinkForComparison(candidate.value);
  if (!value) {
    return false;
  }
  for (const key of NAMED_LINK_KEYS) {
    if (normalizeLinkForComparison(profile[key]) === value) {
      return true;
    }
  }
  return candidates.some(
    (other) =>
      other.id !== candidate.id &&
      other.target.section === "contact" &&
      (NAMED_LINK_KEYS as readonly string[]).includes(other.target.key) &&
      normalizeLinkForComparison(other.value) === value,
  );
}

/**
 * A link record is one more card in Profile > Links, so the same address must
 * not arrive twice. Readings compare by normalized URL (scheme, `www.`, case
 * and end slash ignored): `https://site.example/` and `site.example` read as
 * two links and the Portfolio card appeared twice. A link that repeats a
 * project's own URL or a contact link proposed in the same run adds nothing:
 * the resume's project links had been cloned into "Other" links. Among link
 * readings of one URL, the strongest one stays.
 */
function isDuplicateLinkRecordCandidate(
  candidate: ResumeImportFieldCandidate,
  candidates: readonly ResumeImportFieldCandidate[],
): boolean {
  const url = linkRecordUrl(candidate);
  if (!url) return false;
  const ownIndex = candidates.indexOf(candidate);
  return candidates.some((other, index) => {
    if (other === candidate || other.id === candidate.id) return false;
    if (other.target.section === "project") {
      return projectUrlsOf(other.value).includes(url);
    }
    if (
      other.target.section === "contact" &&
      [...NAMED_LINK_KEYS, ...GENERIC_LINK_KEYS].includes(other.target.key)
    ) {
      return normalizeLinkForComparison(other.value) === url;
    }
    if (linkRecordUrl(other) !== url) return false;
    const otherScore = candidateScore(other);
    const ownScore = candidateScore(candidate);
    return (
      otherScore > ownScore || (otherScore === ownScore && index < ownIndex)
    );
  });
}
