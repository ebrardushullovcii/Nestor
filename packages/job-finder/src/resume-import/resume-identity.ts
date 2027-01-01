import {
  isFreshStartCandidateProfile,
  resolveResumeContactIdentity,
  type CandidateProfile,
  type ResumeIdentityOwnershipAcknowledgement,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";

import {
  type ResumeIdentityValues,
  clean,
  comparable,
  isLikelyPersonName,
  isLikelyPersonNamePart,
  comparableEmail,
  comparablePhone,
  extractCanonicalResumeIdentity,
  deriveResumeNameParts,
} from "./saved-profile/resume-source-identity";
export { deriveResumeNameParts } from "./saved-profile/resume-source-identity";
export { isLikelyPersonName } from "./saved-profile/resume-source-identity";

interface ResumeIdentityResolution {
  /** The one identity snapshot used by resume generation and rendering. */
  identity: ResumeIdentityValues;
  /** Profile/source contradictions that require review before rendering. */
  mismatchReasons: readonly string[];
}

const identityCandidateKeys = new Set([
  "firstName",
  "middleName",
  "lastName",
  "fullName",
  "email",
  "phone",
  "currentLocation",
  "preferredEmail",
  "preferredPhone",
]);

function composedProfileName(profile: CandidateProfile): string | null {
  return clean(
    [profile.firstName, profile.middleName, profile.lastName]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" "),
  );
}

function isFreshPlaceholderIdentityProfile(profile: CandidateProfile): boolean {
  if (!isFreshStartCandidateProfile(profile)) {
    return false;
  }

  return (
    !clean(profile.fullName) ||
    comparable(profile.fullName) === "new candidate" ||
    comparable(profile.firstName) === "new" ||
    comparable(profile.lastName) === "candidate"
  );
}

function isPlaceholderIdentityValue(
  profile: CandidateProfile,
  key: string,
  value: string | null,
): boolean {
  if (!value || !isFreshStartCandidateProfile(profile)) {
    return false;
  }

  const normalized = comparable(value);
  return (
    (key === "fullName" && normalized === "new candidate") ||
    (key === "firstName" && normalized === "new") ||
    (key === "lastName" && normalized === "candidate")
  );
}

function candidateIdentityValue(
  candidate: ResumeImportFieldCandidate,
): { key: string; value: string } | null {
  if (
    !identityCandidateKeys.has(candidate.target.key) ||
    !["identity", "contact", "location", "application_identity"].includes(
      candidate.target.section,
    ) ||
    typeof candidate.value !== "string" ||
    !candidate.value.trim()
  ) {
    return null;
  }

  if (
    candidate.target.key === "fullName" &&
    !isLikelyPersonName(candidate.value)
  ) {
    return null;
  }

  if (
    ["firstName", "middleName", "lastName"].includes(candidate.target.key) &&
    !isLikelyPersonNamePart(candidate.value)
  ) {
    return null;
  }

  return { key: candidate.target.key, value: candidate.value };
}

function currentValueForCandidate(
  profile: CandidateProfile,
  key: string,
): string | null {
  switch (key) {
    case "firstName":
      return profile.firstName;
    case "middleName":
      return profile.middleName;
    case "lastName":
      return profile.lastName;
    case "fullName":
      return (
        composedProfileName(profile) ??
        clean(profile.fullName) ??
        clean(profile.preferredDisplayName)
      );
    case "email":
      return (
        clean(profile.email) ??
        clean(profile.applicationIdentity.preferredEmail)
      );
    case "preferredEmail":
      return profile.applicationIdentity.preferredEmail ?? profile.email;
    case "phone":
      return (
        clean(profile.phone) ??
        clean(profile.applicationIdentity.preferredPhone)
      );
    case "preferredPhone":
      return profile.applicationIdentity.preferredPhone ?? profile.phone;
    case "currentLocation":
      return profile.currentLocation;
    default:
      return null;
  }
}

function valuesMatch(key: string, left: string, right: string): boolean {
  if (key.toLowerCase().includes("email")) {
    return comparableEmail(left) === comparableEmail(right);
  }
  if (key.toLowerCase().includes("phone")) {
    return comparablePhone(left) === comparablePhone(right);
  }
  return comparable(left) === comparable(right);
}

/**
 * The choice the person can make when a document names someone else.
 *
 * Returns the exact source values the block is about, so the screen can quote
 * them, and the acknowledgement to save if the person says the document is
 * theirs. Nothing here decides anything: writing the acknowledgement is the
 * person's action, and until they take it the mismatch still blocks.
 */
export function describeResumeIdentityOwnershipChoice(
  profile: CandidateProfile,
  sourceCandidates: readonly ResumeImportFieldCandidate[] = [],
  now: string = new Date().toISOString(),
): {
  sourceFullName: string | null;
  sourceEmail: string | null;
  profileFullName: string | null;
  acknowledgement: ResumeIdentityOwnershipAcknowledgement;
} {
  const { identity } = resolveResumeIdentity(profile, sourceCandidates);
  const sourceIdentity = extractCanonicalResumeIdentity(
    profile.baseResume.textContent,
    sourceCandidates,
    profile.baseResume.sourceIdentity,
  );

  return {
    sourceFullName: sourceIdentity.fullName ?? null,
    sourceEmail: sourceIdentity.email ?? null,
    profileFullName: identity.fullName,
    acknowledgement: {
      acknowledgedSourceFullName: sourceIdentity.fullName ?? null,
      acknowledgedSourceEmail: sourceIdentity.email ?? null,
      acknowledgedAt: now,
    },
  };
}

/**
 * Applies the imported resume's visible name to the editable profile after the
 * person explicitly chooses that direction. The source text remains intact;
 * only the profile identity used by future resumes and applications changes.
 */
export function useResumeSourceNameForProfile(
  profile: CandidateProfile,
  sourceCandidates: readonly ResumeImportFieldCandidate[] = [],
): CandidateProfile {
  const { sourceFullName } = describeResumeIdentityOwnershipChoice(
    profile,
    sourceCandidates,
  );
  if (!sourceFullName) {
    return profile;
  }

  return {
    ...profile,
    ...deriveResumeNameParts(sourceFullName),
    fullName: sourceFullName,
    preferredDisplayName: null,
    resumeIdentityOwnership: null,
  };
}

/**
 * Resolves all resume header fields from one coherent, user-visible identity.
 * Preferred display/contact values are treated as a single intentional choice;
 * the canonical imported source is retained only for contradiction detection.
 */
export function resolveResumeIdentity(
  profile: CandidateProfile,
  sourceCandidates: readonly ResumeImportFieldCandidate[] = [],
): ResumeIdentityResolution {
  // Compare whole names. A given name or surname can itself span several
  // words, so splitting the composed name again loses information.
  const canonicalName = composedProfileName(profile) ?? clean(profile.fullName);
  const identity = resolveResumeContactIdentity(profile);
  const mismatchReasons: string[] = [];

  const sourceIdentity = extractCanonicalResumeIdentity(
    profile.baseResume.textContent,
    sourceCandidates,
    profile.baseResume.sourceIdentity,
  );

  // A fresh placeholder profile is expected to be paired with a newly
  // imported source. An original can show either the person's Basics or
  // their chosen application identity. Rendering still uses their preference.
  const ownership = profile.resumeIdentityOwnership ?? null;
  const ownsSourceName =
    ownership !== null &&
    sourceIdentity.fullName !== null &&
    comparable(ownership.acknowledgedSourceFullName) ===
      comparable(sourceIdentity.fullName);
  const ownsSourceEmail =
    ownership !== null &&
    sourceIdentity.email !== null &&
    comparableEmail(ownership.acknowledgedSourceEmail) ===
      comparableEmail(sourceIdentity.email);

  checkSourceIdentityMismatches(profile, sourceIdentity, identity, {
    canonicalName,
    ownsSourceName,
    ownsSourceEmail,
    mismatchReasons,
  });

  return { identity, mismatchReasons };
}

/** A name mismatch also holds unrelated fields from the same document.
 * They can still be pending after the name itself was corrected. */
export function hasDocumentIdentityHold(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return (
    candidate.resolution === "needs_review" &&
    Boolean(
      candidate.resolutionReason?.startsWith(
        "identity_mismatch_requires_review:",
      ),
    ) &&
    (candidate.target.key === "fullName" ||
      candidateIdentityValue(candidate) === null)
  );
}

/**
 * Returns candidates whose identity values contradict the current user-visible
 * profile. They remain review-only even when parser confidence would otherwise
 * permit auto-application.
 */
export function findResumeImportIdentityConflicts(
  profile: CandidateProfile,
  candidates: readonly ResumeImportFieldCandidate[],
): ReadonlyMap<string, string> {
  const conflicts = new Map<string, string>();

  for (const candidate of candidates) {
    const identityValue = candidateIdentityValue(candidate);
    if (!identityValue) {
      continue;
    }

    const currentValue = currentValueForCandidate(profile, identityValue.key);
    if (
      !currentValue ||
      isPlaceholderIdentityValue(profile, identityValue.key, currentValue) ||
      valuesMatch(identityValue.key, identityValue.value, currentValue)
    ) {
      continue;
    }

    conflicts.set(
      candidate.id,
      `Imported ${identityValue.key} '${identityValue.value}' conflicts with the current visible identity '${currentValue}'.`,
    );
  }

  return conflicts;
}

export function findResumeDraftIdentityConflicts(
  profile: CandidateProfile,
  draftIdentity: Partial<ResumeIdentityValues> | null | undefined,
): string[] {
  if (!draftIdentity) {
    return [];
  }

  const resolved = resolveResumeIdentity(profile).identity;
  const conflicts: string[] = [];
  const fields: Array<keyof ResumeIdentityValues> = [
    "fullName",
    "email",
    "phone",
    "location",
  ];

  for (const field of fields) {
    const draftValue = clean(draftIdentity[field]);
    const resolvedValue = clean(resolved[field]);
    if (
      draftValue &&
      resolvedValue &&
      !valuesMatch(field, draftValue, resolvedValue) &&
      !(
        field === "location" &&
        locationKeepsProfilePlace(draftValue, resolvedValue)
      )
    ) {
      conflicts.push(
        `The saved draft ${field} '${draftValue}' does not match the resolved profile identity '${resolvedValue}'.`,
      );
    }
  }

  return conflicts;
}

/**
 * A header location that still names the profile's place with a note added
 * ("Berlin, Germany (open to remote)") is the person describing where they
 * work, not a different person. It used to block the preview as an identity
 * mismatch. A location that drops the profile's place still counts.
 */
function locationKeepsProfilePlace(
  draftLocation: string,
  profileLocation: string,
): boolean {
  const draftComparable = comparable(draftLocation);
  const profileComparable = comparable(profileLocation);
  return (
    profileComparable.length > 0 &&
    ` ${draftComparable} `.includes(` ${profileComparable} `)
  );
}

export function resumeIdentityMismatchMessage(
  mismatchReasons: readonly string[],
): string {
  return [
    "Check the name and contact details on this resume:",
    ...mismatchReasons,
    "The resume uses your profile's details. If that is right, nothing else is needed.",
  ].join(" ");
}

function checkSourceIdentityMismatches(
  profile: CandidateProfile,
  sourceIdentity: Partial<ResumeIdentityValues>,
  identity: ResumeIdentityResolution["identity"],
  {
    canonicalName,
    ownsSourceName,
    ownsSourceEmail,
    mismatchReasons,
  }: {
    canonicalName: string | null;
    ownsSourceName: boolean;
    ownsSourceEmail: boolean;
    mismatchReasons: string[];
  },
) {
  if (
    !isFreshPlaceholderIdentityProfile(profile) &&
    !ownsSourceName &&
    sourceIdentity.fullName &&
    identity.fullName &&
    (!canonicalName ||
      !valuesMatch("fullName", sourceIdentity.fullName, canonicalName)) &&
    !valuesMatch("fullName", sourceIdentity.fullName, identity.fullName)
  ) {
    mismatchReasons.push(
      `The imported resume identifies '${sourceIdentity.fullName}', but the visible resume identity is '${identity.fullName}'.`,
    );
  }
  if (
    !isFreshPlaceholderIdentityProfile(profile) &&
    !ownsSourceEmail &&
    sourceIdentity.email &&
    identity.email &&
    (!profile.email ||
      !valuesMatch("email", sourceIdentity.email, profile.email)) &&
    !valuesMatch("email", sourceIdentity.email, identity.email)
  ) {
    mismatchReasons.push(
      `The imported resume email '${sourceIdentity.email}' conflicts with the visible resume email '${identity.email}'.`,
    );
  }
}
