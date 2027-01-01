import type {
  CandidateProfile,
  JobSearchPreferences,
  ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  savedProfileLinkUrls,
  normalizeLinkForComparison,
} from "../saved-profile/resume-import-link-comparison";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import { applyCandidateResolution } from "./resume-import-candidate-resolution";
import { normalizePhoneDigits } from "../workflow/resume-import-scalar-matching";
import { isObject, toStringArray } from "../workflow/resume-import-common";
import type { ReconciliationWorkspace } from "./resume-import-reconciliation-input";

/**
 * Shared-memory and cross-stage candidates should not linger in `needs_review`
 * when the exact value is already saved on `profile` or `auto_applied` in this
 * same reconciliation run (for example `preferredLinkUrls` matching an
 * auto-applied `contact.githubUrl`).
 */
export function resolveCandidatesAlreadyAppliedInRun(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  const savedLinks = savedProfileLinkUrls(profile);
  const autoAppliedLinks = new Set<string>();
  const autoAppliedEmails = new Set<string>();
  const autoAppliedPhones = new Set<string>();

  for (const candidate of candidates) {
    if (candidate.resolution !== "auto_applied") {
      continue;
    }
    collectAppliedContact(candidate, {
      autoAppliedLinks,
      autoAppliedEmails,
      autoAppliedPhones,
    });
  }

  return candidates.map((candidate) => {
    if (candidate.resolution !== "needs_review") {
      return candidate;
    }

    const resolvedLinks = resolveAppliedLinkChoices(
      { profile, searchPreferences },
      candidate,
      savedLinks,
      autoAppliedLinks,
    );
    if (resolvedLinks) return resolvedLinks;

    if (
      candidate.target.section === "application_identity" &&
      candidate.target.key === "preferredEmail" &&
      typeof candidate.value === "string" &&
      autoAppliedEmails.has(normalizeText(candidate.value))
    ) {
      return applyCandidateResolution(
        { profile, searchPreferences },
        candidate,
        "auto_applied",
        { reason: "applied_into_empty_profile" },
      );
    }

    if (
      candidate.target.section === "application_identity" &&
      candidate.target.key === "preferredPhone" &&
      typeof candidate.value === "string" &&
      autoAppliedPhones.has(normalizePhoneDigits(candidate.value))
    ) {
      return applyCandidateResolution(
        { profile, searchPreferences },
        candidate,
        "auto_applied",
        { reason: "applied_into_empty_profile" },
      );
    }

    return candidate;
  });
}

type AppliedContact = {
  autoAppliedLinks: Set<string>;
  autoAppliedEmails: Set<string>;
  autoAppliedPhones: Set<string>;
};

function collectAppliedContact(
  candidate: ResumeImportFieldCandidate,
  { autoAppliedLinks, autoAppliedEmails, autoAppliedPhones }: AppliedContact,
) {
  if (
    candidate.target.section === "contact" &&
    ["linkedinUrl", "githubUrl", "portfolioUrl", "personalWebsiteUrl"].includes(
      candidate.target.key,
    )
  ) {
    const normalized = normalizeLinkForComparison(candidate.value);
    if (normalized) autoAppliedLinks.add(normalized);
  } else if (candidate.target.section === "link") {
    const rawUrl = isObject(candidate.value)
      ? candidate.value.url
      : candidate.value;
    const normalized = normalizeLinkForComparison(rawUrl);
    if (normalized) autoAppliedLinks.add(normalized);
  } else if (
    candidate.target.section === "contact" &&
    candidate.target.key === "email" &&
    typeof candidate.value === "string"
  ) {
    const normalized = normalizeText(candidate.value);
    if (normalized) autoAppliedEmails.add(normalized);
  } else if (
    candidate.target.section === "contact" &&
    candidate.target.key === "phone" &&
    typeof candidate.value === "string"
  ) {
    const digits = normalizePhoneDigits(candidate.value);
    if (digits) autoAppliedPhones.add(digits);
  }
}

function resolveAppliedLinkChoices(
  workspace: ReconciliationWorkspace,
  candidate: ResumeImportFieldCandidate,
  savedLinks: Set<string>,
  autoAppliedLinks: Set<string>,
) {
  const { profile, searchPreferences } = workspace;
  if (
    candidate.target.section === "application_identity" &&
    candidate.target.key === "preferredLinkUrls"
  ) {
    const urls = toStringArray(candidate.value)
      .map((entry) => normalizeLinkForComparison(entry))
      .filter((entry): entry is string => Boolean(entry));
    if (
      urls.length > 0 &&
      urls.every((url) => savedLinks.has(url) || autoAppliedLinks.has(url))
    ) {
      const allAlreadySaved = urls.every((url) => savedLinks.has(url));
      return applyCandidateResolution(
        { profile, searchPreferences },
        candidate,
        allAlreadySaved ? "rejected" : "auto_applied",
        {
          reason: allAlreadySaved
            ? "already_matches_workspace_value"
            : "applied_into_empty_profile",
        },
      );
    }
  }
  return undefined;
}
