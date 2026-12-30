import { useEffect, useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import type {
  CandidateProfile,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import {
  createProfileEditorValues,
  type ProfileEditorValues,
} from "../profile/profile-editor";
import { buildProfileSetupPayload } from "./build-setup-profile-payload";
import {
  mergeDirtyEditorValues,
  conflictsWithDirtyEdit,
  profileEditorDirtyFields,
} from "./merge-setup-editor-values";
import type { useSetupBackgroundNotice } from "./use-setup-background-notice";
import type { useSetupSaveEcho } from "./use-setup-save-echo";

type SyncTools = {
  save: ReturnType<typeof useSetupSaveEcho>;
  background: ReturnType<typeof useSetupBackgroundNotice>;
  runWithoutDraftEditSignal: <T>(run: () => T) => T;
};

function buildOrderedContentFingerprint(value: unknown): string {
  return JSON.stringify(value) ?? "undefined";
}

export function useSetupProfileSnapshot(input: {
  profile: CandidateProfile;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
}) {
  const latestProfileRef = useRef(input.profile);
  const [initialFingerprints] = useState(() => ({
    profile: buildOrderedContentFingerprint(input.profile),
    reviewCandidates: buildOrderedContentFingerprint(
      input.latestResumeImportReviewCandidates,
    ),
  }));
  const seenProfileContentFingerprintRef = useRef(initialFingerprints.profile);
  const seenReviewCandidatesContentFingerprintRef = useRef(
    initialFingerprints.reviewCandidates,
  );
  const pendingCanonicalProfileRef = useRef(input.profile);
  const pendingCanonicalReviewCandidatesRef = useRef(
    input.latestResumeImportReviewCandidates,
  );

  return {
    latestProfileRef,
    seenProfileContentFingerprintRef,
    seenReviewCandidatesContentFingerprintRef,
    pendingCanonicalProfileRef,
    pendingCanonicalReviewCandidatesRef,
  };
}

export function useSyncSetupProfile(
  input: {
    profile: CandidateProfile;
    latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  },
  profileForm: UseFormReturn<ProfileEditorValues>,
  snapshot: ReturnType<typeof useSetupProfileSnapshot>,
  tools: SyncTools,
) {
  const {
    latestProfileRef,
    seenProfileContentFingerprintRef,
    seenReviewCandidatesContentFingerprintRef,
    pendingCanonicalProfileRef,
    pendingCanonicalReviewCandidatesRef,
  } = snapshot;

  const { save, background, runWithoutDraftEditSignal } = tools;
  const { ownSaveRef, inFlightOwnSaveRef } = save;
  const { applyBackgroundConflictSurface } = background;
  function adoptClean(
    profile: CandidateProfile,
    candidates: readonly ResumeImportFieldCandidateSummary[],
  ) {
    ownSaveRef.current.profile = null;
    inFlightOwnSaveRef.current.profile = null;
    latestProfileRef.current = profile;
    runWithoutDraftEditSignal(() =>
      profileForm.reset(createProfileEditorValues(profile, candidates)),
    );
    background.adopted("profile", "clear");
  }

  function adoptDirtyMerge(
    draftValues: ProfileEditorValues,
    profileChangedSinceSeen: boolean,
  ) {
    const mergeOutcome = mergeProfileSnapshot({
      profile: input.profile,
      candidates: input.latestResumeImportReviewCandidates,
      draftValues,
      baseline: latestProfileRef.current,
      ownSave: inFlightOwnSaveRef.current.profile,
      formDirtyFields: profileForm.formState.dirtyFields,
    });
    if (!mergeOutcome) {
      // Atomic abort: keep every local value, keep the previous baseline for
      // stale-save protection, and leave dirty guards untouched. The surface
      // is marked conflicted so the discard-and-reload affordance appears and
      // a later Save is checked against the pre-conflict baseline.
      background.blocked("profile");
      return;
    }

    const mergedDraftUnchanged =
      buildOrderedContentFingerprint(mergeOutcome.value) ===
      buildOrderedContentFingerprint(draftValues);
    inFlightOwnSaveRef.current.profile = null;
    latestProfileRef.current = input.profile;
    runWithoutDraftEditSignal(() =>
      profileForm.reset(mergeOutcome.value as ProfileEditorValues, {
        keepDirty: true,
      }),
    );
    background.adopted(
      "profile",
      profileChangedSinceSeen || !mergedDraftUnchanged ? "merged" : "keep",
    );
  }

  useEffect(() => {
    const incomingProfileFingerprint = buildOrderedContentFingerprint(
      input.profile,
    );
    const incomingCandidatesFingerprint = buildOrderedContentFingerprint(
      input.latestResumeImportReviewCandidates,
    );
    const profileChangedSinceSeen =
      incomingProfileFingerprint !== seenProfileContentFingerprintRef.current;
    const candidatesChangedSinceSeen =
      incomingCandidatesFingerprint !==
      seenReviewCandidatesContentFingerprintRef.current;
    const draftValues = profileForm.getValues();
    const isSavedProfileDraftEcho = isProfileSaveEcho(
      input,
      profileForm,
      draftValues,
      {
        baseline: latestProfileRef.current,
        pendingCanonical: pendingCanonicalProfileRef.current,
        ownProfile: ownSaveRef.current.profile,
        profileChangedSinceSeen,
        incomingProfileFingerprint,
      },
    );

    // Seen/pending trackers advance on every path; the save baseline only
    // advances when a form actually adopts content.
    seenProfileContentFingerprintRef.current = incomingProfileFingerprint;
    seenReviewCandidatesContentFingerprintRef.current =
      incomingCandidatesFingerprint;
    pendingCanonicalProfileRef.current = input.profile;
    pendingCanonicalReviewCandidatesRef.current =
      input.latestResumeImportReviewCandidates;

    if (isSavedProfileDraftEcho) {
      adoptClean(input.profile, input.latestResumeImportReviewCandidates);
      return;
    }

    if (!profileChangedSinceSeen && !candidatesChangedSinceSeen) {
      return;
    }

    if (!profileForm.formState.isDirty) {
      adoptClean(input.profile, input.latestResumeImportReviewCandidates);
      return;
    }

    adoptDirtyMerge(draftValues, profileChangedSinceSeen);
  }, [
    applyBackgroundConflictSurface,
    input.latestResumeImportReviewCandidates,
    input.profile,
    profileForm,
  ]);

  // A successful save can normalize to canonical data (e.g. whitespace-only
  // edits). Clear its dirty state even when no snapshot echoes it.
  function reconcile(profile: CandidateProfile) {
    if (
      ownSaveRef.current.profile === profile &&
      profileForm.formState.isDirty &&
      buildOrderedContentFingerprint(profile) ===
        buildOrderedContentFingerprint(pendingCanonicalProfileRef.current)
    ) {
      adoptClean(
        pendingCanonicalProfileRef.current,
        pendingCanonicalReviewCandidatesRef.current,
      );
    }
  }

  function discard() {
    runWithoutDraftEditSignal(() =>
      profileForm.reset(
        createProfileEditorValues(
          input.profile,
          input.latestResumeImportReviewCandidates,
        ),
      ),
    );
    latestProfileRef.current = input.profile;
  }

  return { discard, reconcile };
}

function mergeProfileSnapshot({
  profile,
  candidates,
  draftValues,
  baseline,
  ownSave,
  formDirtyFields,
}: {
  profile: CandidateProfile;
  candidates: readonly ResumeImportFieldCandidateSummary[];
  draftValues: ProfileEditorValues;
  baseline: CandidateProfile;
  ownSave: CandidateProfile | null;
  formDirtyFields: unknown;
}) {
  // Meaningful external update while dirty: merge the fresh canonical
  // editor values under the kept dirty edits.
  const dirtyProfileFields = profileEditorDirtyFields(formDirtyFields);
  const incomingEditorValues = createProfileEditorValues(profile, candidates);
  const mergeOutcome = mergeDirtyEditorValues(
    incomingEditorValues,
    draftValues,
    dirtyProfileFields,
  );

  if (
    mergeOutcome.status === "conflict" ||
    conflictsWithDirtyEdit({
      before: createProfileEditorValues(baseline, candidates),
      incoming: incomingEditorValues,
      draft: draftValues,
      dirty: dirtyProfileFields,
      ownSave: ownSave
        ? createProfileEditorValues(ownSave, candidates)
        : undefined,
    })
  ) {
    return null;
  }
  return mergeOutcome;
}

function isProfileSaveEcho(
  input: {
    profile: CandidateProfile;
    latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  },
  profileForm: UseFormReturn<ProfileEditorValues>,
  draftValues: ProfileEditorValues,
  {
    baseline,
    pendingCanonical,
    ownProfile,
    profileChangedSinceSeen,
    incomingProfileFingerprint,
  }: {
    baseline: CandidateProfile;
    pendingCanonical: CandidateProfile;
    ownProfile: CandidateProfile | null;
    profileChangedSinceSeen: boolean;
    incomingProfileFingerprint: string;
  },
) {
  // Own-save echo detection runs first, even when canonical content
  // changed. Screens build their save payload against the newest canonical
  // they have seen, so the echo is matched against both the loaded baseline
  // and that pending canonical before anything else decides.
  const savedDraftPayload = buildProfileSetupPayload(
    baseline,
    draftValues,
  ).payload;
  const pendingCanonicalPayload = buildProfileSetupPayload(
    pendingCanonical,
    draftValues,
  ).payload;
  const savedDraftEchoFingerprints = new Set(
    [savedDraftPayload, pendingCanonicalPayload]
      .filter((payload) => payload !== undefined)
      .map((payload) => buildOrderedContentFingerprint(payload)),
  );
  const ownProfileOverlay = ownProfile
    ? mergeDirtyEditorValues(
        createProfileEditorValues(
          input.profile,
          input.latestResumeImportReviewCandidates,
        ),
        createProfileEditorValues(
          ownProfile,
          input.latestResumeImportReviewCandidates,
        ),
        profileForm.formState.dirtyFields,
      )
    : null;
  return (
    profileForm.formState.isDirty &&
    (savedDraftEchoFingerprints.has(incomingProfileFingerprint) ||
      (profileChangedSinceSeen &&
        ownProfileOverlay?.status === "merged" &&
        buildOrderedContentFingerprint(ownProfileOverlay.value) ===
          buildOrderedContentFingerprint(
            createProfileEditorValues(
              input.profile,
              input.latestResumeImportReviewCandidates,
            ),
          )))
  );
}
