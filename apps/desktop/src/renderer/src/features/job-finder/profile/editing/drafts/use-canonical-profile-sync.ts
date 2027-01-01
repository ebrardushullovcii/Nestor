import { useEffect } from "react";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import {
  buildProfilePayload,
  createProfileEditorValues,
} from "../profile-editor";
import type { ProfileEditorValues } from "../profile-editor";
import {
  backgroundMergedNoticeMessage,
  backgroundConflictNoticeMessage,
  resolvedBackgroundMergeNotice,
} from "../fields/use-profile-form-notices";
import {
  mergeDirtyEditorValues,
  profileEditorDirtyFields,
  conflictsWithDirtyEdit,
} from "./profile-dirty-editor-merge";
import { buildOrderedContentFingerprint } from "./use-profile-form-baselines";
import type { ProfileScreenFormInput, ProfileForm } from "../fields/profile-form-types";
import type { ProfileFormNotices } from "../fields/use-profile-form-notices";
import type { CanonicalFormBaselines } from "./use-profile-form-baselines";
import type { RunWithoutDraftEditSignal } from "./use-profile-draft-signal";

export function useCanonicalProfileSync({
  input,
  baseline,
  notices,
  profileForm,
  languageArray,
  runWithoutDraftEditSignal,
}: {
  input: ProfileScreenFormInput;
  baseline: CanonicalFormBaselines;
  notices: ProfileFormNotices;
  profileForm: ProfileForm;
  languageArray: ProfileBackgroundArrays["languageArray"];
  runWithoutDraftEditSignal: RunWithoutDraftEditSignal;
}) {
  const {
    pendingOwnSave,
    latestProfileRef,
    seenProfileContentFingerprintRef,
    seenReviewCandidatesContentFingerprintRef,
    pendingCanonicalProfileRef,
  } = baseline;
  const { applyBackgroundConflictSurface, setBackgroundMergeNotice } = notices;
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
    // Own-save echo detection runs first, even when canonical content
    // changed. Screens build their save payload against the newest canonical
    // they have seen, so the echo is matched against both the loaded baseline
    // and that pending canonical before anything else decides.
    // Only an edited form can be echoing its own save, so an untouched one
    // builds and validates no payloads here.
    const draftValues = profileForm.getValues();
    const isSavedProfileDraftEcho =
      profileForm.formState.isDirty &&
      isEchoOfSavedProfileDraft(
        input,
        draftValues,
        [latestProfileRef.current, pendingCanonicalProfileRef.current],
        incomingProfileFingerprint,
      );

    // Seen/pending trackers advance on every path; the baseline advances only when the form adopts content.
    seenProfileContentFingerprintRef.current = incomingProfileFingerprint;
    seenReviewCandidatesContentFingerprintRef.current =
      incomingCandidatesFingerprint;
    pendingCanonicalProfileRef.current = input.profile;

    if (isSavedProfileDraftEcho) {
      pendingOwnSave.current.profile = null;
      latestProfileRef.current = input.profile;
      restoreAfterProfileSave({
        input,
        profileForm,
        draftValues,
        profileChangedSinceSeen,
        replaceLanguages: languageArray.replace,
        runWithoutDraftEditSignal,
      });
      finishProfileSync(notices, null);
      return;
    }

    if (!profileChangedSinceSeen && !candidatesChangedSinceSeen) {
      return;
    }

    if (!profileForm.formState.isDirty) {
      pendingOwnSave.current.profile = null;
      latestProfileRef.current = input.profile;
      runWithoutDraftEditSignal(() =>
        profileForm.reset(
          createProfileEditorValues(
            input.profile,
            input.latestResumeImportReviewCandidates,
          ),
        ),
      );
      finishProfileSync(notices, null);
      return;
    }

    // Meaningful external update while dirty: merge the fresh canonical
    // editor values under the kept dirty edits.
    const dirtyProfileFields = profileEditorDirtyFields(
      profileForm.formState.dirtyFields,
    );
    const mergeOutcome = mergeDirtyEditorValues(
      createProfileEditorValues(
        input.profile,
        input.latestResumeImportReviewCandidates,
      ),
      draftValues,
      dirtyProfileFields,
    );

    if (
      mergeOutcome.status === "conflict" ||
      conflictsWithDirtyEdit(
        {
          before: createProfileEditorValues(
            latestProfileRef.current,
            input.latestResumeImportReviewCandidates,
          ),
          incoming: createProfileEditorValues(
            input.profile,
            input.latestResumeImportReviewCandidates,
          ),
          draft: draftValues,
          ownSave: pendingOwnSave.current.profile
            ? createProfileEditorValues(
                pendingOwnSave.current.profile,
                input.latestResumeImportReviewCandidates,
              )
            : undefined,
        },
        dirtyProfileFields,
      )
    ) {
      // Atomic abort: keep every local value, keep the previous baseline for
      // stale-save protection, and leave dirty guards untouched. The surface
      // is marked conflicted so the discard-and-reload affordance appears and
      // a later Save overwrites only with explicit intent.
      applyBackgroundConflictSurface("profile", true);
      setBackgroundMergeNotice(backgroundConflictNoticeMessage);
      return;
    }

    latestProfileRef.current = input.profile;
    runWithoutDraftEditSignal(() => {
      if (
        buildOrderedContentFingerprint(mergeOutcome.value) ===
        buildOrderedContentFingerprint(draftValues)
      ) {
        profileForm.reset(
          createProfileEditorValues(
            input.profile,
            input.latestResumeImportReviewCandidates,
          ),
          {
            keepValues: true,
            keepDirty: true,
          },
        );
      } else
        profileForm.reset(mergeOutcome.value as ProfileEditorValues, {
          keepDirty: true,
        });
    });
    finishProfileSync(notices, backgroundMergedNoticeMessage);
  }, [
    applyBackgroundConflictSurface,
    input.latestResumeImportReviewCandidates,
    input.profile,
    languageArray.replace,
    profileForm,
  ]);
}

function restoreAfterProfileSave({
  input,
  profileForm,
  draftValues,
  profileChangedSinceSeen,
  replaceLanguages,
  runWithoutDraftEditSignal,
}: {
  input: ProfileScreenFormInput;
  profileForm: ProfileForm;
  draftValues: ProfileEditorValues;
  profileChangedSinceSeen: boolean;
  replaceLanguages: ProfileBackgroundArrays["languageArray"]["replace"];
  runWithoutDraftEditSignal: RunWithoutDraftEditSignal;
}) {
  runWithoutDraftEditSignal(() => {
    const incoming = createProfileEditorValues(
      input.profile,
      input.latestResumeImportReviewCandidates,
    );
    // Canonical contact following belongs to this save too. Adopt it before
    // keeping focused inputs, so old hidden values cannot become new edits.
    // The read-only location line must track the saved parts even
    // while keepValues protects the input that still has focus.
    profileForm.setValue(
      "identity.currentLocation",
      incoming.identity.currentLocation,
      { shouldDirty: false },
    );
    profileForm.setValue(
      "applicationIdentity.preferredEmail",
      incoming.applicationIdentity.preferredEmail,
      { shouldDirty: false },
    );
    profileForm.setValue(
      "applicationIdentity.preferredPhone",
      incoming.applicationIdentity.preferredPhone,
      { shouldDirty: false },
    );
    profileForm.reset(incoming, { keepValues: profileChangedSinceSeen });
  });
  // Incomplete added rows are omitted by the save payload. They are still
  // the person's draft and must survive the response to that save.
  const canonicalLanguageIds = new Set(
    createProfileEditorValues(
      input.profile,
      input.latestResumeImportReviewCandidates,
    ).languages.map((row) => row.id),
  );
  if (draftValues.languages.some((row) => !canonicalLanguageIds.has(row.id))) {
    runWithoutDraftEditSignal(() => replaceLanguages(draftValues.languages));
  }
}

function finishProfileSync(
  {
    applyBackgroundConflictSurface,
    setValidationMessage,
    setBackgroundMergeNotice,
    backgroundConflictSurfacesRef,
  }: ProfileFormNotices,
  message: string | null,
) {
  applyBackgroundConflictSurface("profile", false);
  setValidationMessage(null);
  setBackgroundMergeNotice(
    resolvedBackgroundMergeNotice(
      backgroundConflictSurfacesRef.current.preferences,
      message,
    ),
  );
}
function isEchoOfSavedProfileDraft(
  input: ProfileScreenFormInput,
  draftValues: ProfileEditorValues,
  profiles: readonly ProfileScreenFormInput["profile"][],
  incomingProfileFingerprint: string,
) {
  const echoFingerprints = new Set(
    profiles
      .map((profile) => buildProfilePayload(profile, draftValues).payload)
      .filter((payload) => payload !== undefined)
      .map((payload) => buildOrderedContentFingerprint(payload)),
  );
  return (
    echoFingerprints.has(incomingProfileFingerprint) ||
    buildOrderedContentFingerprint(
      createProfileEditorValues(
        input.profile,
        input.latestResumeImportReviewCandidates,
      ),
    ) === buildOrderedContentFingerprint(draftValues)
  );
}
