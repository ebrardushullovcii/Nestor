import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";
import { buildComparableValueFingerprint } from "../review/profile-editor-review-candidates";

// The saved profile and preferences are the same object until the workspace
// changes them, and fingerprinting about 900 job sources each time a tab
// mounted its fields cost a Profile tab switch about 0.1 s.
const savedValueFingerprints = new WeakMap<object, string>();

function savedValueFingerprint(value: object): string {
  let fingerprint = savedValueFingerprints.get(value);
  if (fingerprint === undefined) {
    fingerprint = buildComparableValueFingerprint(value);
    savedValueFingerprints.set(value, fingerprint);
  }
  return fingerprint;
}

export function hasProfileDraftChanges(
  profile: CandidateProfile,
  draftProfile: CandidateProfile | undefined,
): boolean {
  // An untouched form saves the profile it was given.
  if (!draftProfile || draftProfile === profile) {
    return false;
  }

  return (
    savedValueFingerprint(profile) !==
    buildComparableValueFingerprint(draftProfile)
  );
}

export function hasSearchPreferencesDraftChanges(
  searchPreferences: JobSearchPreferences,
  draftSearchPreferences: JobSearchPreferences | undefined,
): boolean {
  if (!draftSearchPreferences || draftSearchPreferences === searchPreferences) {
    return false;
  }

  return (
    savedValueFingerprint(searchPreferences) !==
    buildComparableValueFingerprint(draftSearchPreferences)
  );
}
