import { isDeepStrictEqual } from "node:util";
import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";
import { isObject, stringifyCandidateTarget } from "./resume-import-common";

interface ImportWorkspace {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
}

export interface ImportEditComparison {
  before: ImportWorkspace;
  after: ImportWorkspace;
}

export function hasExplicitUserDecision(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return Boolean(
    candidate.resolvedAt &&
    candidate.resolution !== "needs_review" &&
    candidate.resolutionReason &&
    /setup_|review_/.test(candidate.resolutionReason),
  );
}

const recordCollections = {
  experience: "experiences",
  education: "education",
  certification: "certifications",
  link: "links",
  project: "projects",
  language: "spokenLanguages",
  proof_point: "proofBank",
} as const;

function fieldValue(object: object, key: string): unknown {
  return Object.hasOwn(object, key)
    ? (object as Record<string, unknown>)[key]
    : undefined;
}

function candidateValues(
  { profile, searchPreferences }: ImportWorkspace,
  { section, key }: ResumeImportFieldCandidate["target"],
): unknown {
  if (Object.hasOwn(recordCollections, section))
    return profile[
      recordCollections[section as keyof typeof recordCollections]
    ];

  switch (section) {
    case "search_preferences":
      return [fieldValue(searchPreferences, key), fieldValue(profile, key)];
    case "application_identity":
      return key === "preferredLinkUrls"
        ? profile.applicationIdentity.preferredLinkIds
        : fieldValue(profile.applicationIdentity, key);
    case "work_eligibility":
      return fieldValue(profile.workEligibility, key);
    case "narrative":
      return fieldValue(profile.narrative, key);
    case "skill":
      return [
        profile.skills,
        profile.skillGroups,
        profile.professionalSummary.strengths,
      ];
    default:
      return fieldValue(profile, key);
  }
}

/** Keep suggestions for a concurrently edited field available for review. */
export function holdConcurrentImportCandidates(
  candidates: ResumeImportFieldCandidate[],
  comparisons: readonly ImportEditComparison[],
): ResumeImportFieldCandidate[] {
  const decidedTargets = new Set(
    candidates.filter(hasExplicitUserDecision).map(stringifyCandidateTarget),
  );
  return candidates.map((candidate) => {
    if (
      candidate.resolution !== "auto_applied" ||
      hasExplicitUserDecision(candidate)
    )
      return candidate;
    const edited = comparisons.some(
      ({ before, after }) =>
        !isDeepStrictEqual(
          candidateValues(before, candidate.target),
          candidateValues(after, candidate.target),
        ),
    );
    if (!edited && !decidedTargets.has(stringifyCandidateTarget(candidate)))
      return candidate;
    return {
      ...candidate,
      resolution: "needs_review",
      resolutionReason: "profile_changed_before_apply",
      resolvedAt: null,
    };
  });
}

/**
 * Profile writes can derive other values (for example location parts) and
 * merge records by content. Preserve every saved field that changed, including
 * clears. Treat lists as one field so a deleted or renamed record cannot be
 * recreated under a new ID.
 */
function keepEditedFields(
  imported: unknown,
  current: unknown,
  comparisons: readonly { before: unknown; after: unknown }[],
): unknown {
  const changed = comparisons.filter(
    ({ before, after }) => !isDeepStrictEqual(before, after),
  );
  if (changed.length === 0) return imported;
  if (!isObject(imported) || !isObject(current)) return current;

  return Object.fromEntries(
    [...new Set([...Object.keys(imported), ...Object.keys(current)])].map(
      (key) => [
        key,
        keepEditedFields(
          imported[key],
          current[key],
          changed.map(({ before, after }) => ({
            before: isObject(before) ? before[key] : undefined,
            after: isObject(after) ? after[key] : undefined,
          })),
        ),
      ],
    ),
  );
}

export function keepConcurrentImportEdits(
  imported: ImportWorkspace,
  current: ImportWorkspace,
  comparisons: readonly ImportEditComparison[],
): ImportWorkspace {
  return {
    profile: CandidateProfileSchema.parse(
      keepEditedFields(
        imported.profile,
        current.profile,
        comparisons.map(({ before, after }) => ({
          before: before.profile,
          after: after.profile,
        })),
      ),
    ),
    searchPreferences: JobSearchPreferencesSchema.parse(
      keepEditedFields(
        imported.searchPreferences,
        current.searchPreferences,
        comparisons.map(({ before, after }) => ({
          before: before.searchPreferences,
          after: after.searchPreferences,
        })),
      ),
    ),
  };
}
