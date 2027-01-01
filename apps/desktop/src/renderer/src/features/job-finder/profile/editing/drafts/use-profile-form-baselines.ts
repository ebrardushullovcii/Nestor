import { useRef, useState } from "react";
import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";
import {
  createProfileEditorValues,
  createSearchPreferencesEditorValues,
} from "../profile-editor";
import type {
  ProfileScreenFormInput,
  ProfileForm,
  PreferencesForm,
} from "../fields/profile-form-types";
import type { ProfileFormNotices } from "../fields/use-profile-form-notices";
import type { RunWithoutDraftEditSignal } from "./use-profile-draft-signal";

export function buildOrderedContentFingerprint(value: unknown): string {
  return JSON.stringify(value) ?? "undefined";
}

export function useCanonicalFormBaselines(input: ProfileScreenFormInput) {
  const pendingOwnSave = useRef<{
    profile: CandidateProfile | null;
    goals: JobSearchPreferences | null;
  }>({ profile: null, goals: null });
  const expectOwnSave = (
    profile: CandidateProfile,
    goals: JobSearchPreferences,
  ) => {
    pendingOwnSave.current = { profile, goals };
  };
  const latestProfileRef = useRef(input.profile);
  const latestSearchPreferencesRef = useRef(input.searchPreferences);
  // Taken once: the preferences carry every job source, and serializing them
  // as each ref's initial value on every render made each Profile tab switch
  // stringify about 1 MB.
  const [initialFingerprints] = useState(() => ({
    profile: buildOrderedContentFingerprint(input.profile),
    reviewCandidates: buildOrderedContentFingerprint(
      input.latestResumeImportReviewCandidates,
    ),
    searchPreferences: buildOrderedContentFingerprint(input.searchPreferences),
  }));
  // Seen-fingerprints advance on every effect run (including conflicted
  // merges) so repeated snapshots cannot re-trigger handling, including when a form keeps its existing baseline.
  const seenProfileContentFingerprintRef = useRef(initialFingerprints.profile);
  const seenReviewCandidatesContentFingerprintRef = useRef(
    initialFingerprints.reviewCandidates,
  );
  const seenSearchPreferencesContentFingerprintRef = useRef(
    initialFingerprints.searchPreferences,
  );
  // The newest canonical values seen from the workspace. Screens save against
  // these, so own-save echo detection matches the payload the save emitted
  // even when earlier background updates were left unmerged.
  const pendingCanonicalProfileRef = useRef(input.profile);
  const pendingCanonicalSearchPreferencesRef = useRef(input.searchPreferences);

  return {
    expectOwnSave,
    pendingOwnSave,
    latestProfileRef,
    latestSearchPreferencesRef,
    seenProfileContentFingerprintRef,
    seenReviewCandidatesContentFingerprintRef,
    seenSearchPreferencesContentFingerprintRef,
    pendingCanonicalProfileRef,
    pendingCanonicalSearchPreferencesRef,
  };
}

export type CanonicalFormBaselines = ReturnType<
  typeof useCanonicalFormBaselines
>;

export function discardProfileDraft(
  input: ProfileScreenFormInput,
  {
    profileForm,
    preferencesForm,
  }: { profileForm: ProfileForm; preferencesForm: PreferencesForm },
  {
    pendingOwnSave,
    latestProfileRef,
    latestSearchPreferencesRef,
  }: CanonicalFormBaselines,
  {
    applyBackgroundConflictSurface,
    setValidationMessage,
    setBackgroundMergeNotice,
    runWithoutDraftEditSignal,
  }: ProfileFormNotices & {
    runWithoutDraftEditSignal: RunWithoutDraftEditSignal;
  },
) {
  pendingOwnSave.current = { profile: null, goals: null };
  runWithoutDraftEditSignal(() =>
    profileForm.reset(
      createProfileEditorValues(
        input.profile,
        input.latestResumeImportReviewCandidates,
      ),
    ),
  );
  latestProfileRef.current = input.profile;

  runWithoutDraftEditSignal(() =>
    preferencesForm.reset(
      createSearchPreferencesEditorValues(input.searchPreferences),
    ),
  );
  latestSearchPreferencesRef.current = input.searchPreferences;

  applyBackgroundConflictSurface("profile", false);
  applyBackgroundConflictSurface("preferences", false);
  setValidationMessage(null);
  setBackgroundMergeNotice(null);
}
