import { useEffect } from "react";
import {
  buildSearchPreferencesPayload,
  createSearchPreferencesEditorValues,
} from "../profile-editor";
import type { SearchPreferencesEditorValues } from "../profile-editor";
import {
  backgroundMergedNoticeMessage,
  backgroundConflictNoticeMessage,
  resolvedBackgroundMergeNotice,
} from "../fields/use-profile-form-notices";
import {
  mergeDirtyEditorValues,
  conflictsWithDirtyEdit,
} from "./profile-dirty-editor-merge";
import { buildOrderedContentFingerprint } from "./use-profile-form-baselines";
import type {
  ProfileScreenFormInput,
  PreferencesForm,
} from "../fields/profile-form-types";
import type { ProfileFormNotices } from "../fields/use-profile-form-notices";
import type { CanonicalFormBaselines } from "./use-profile-form-baselines";
import type { RunWithoutDraftEditSignal } from "./use-profile-draft-signal";

export function useCanonicalPreferencesSync({
  input,
  baseline,
  notices,
  preferencesForm,
  runWithoutDraftEditSignal,
}: {
  input: ProfileScreenFormInput;
  baseline: CanonicalFormBaselines;
  notices: ProfileFormNotices;
  preferencesForm: PreferencesForm;
  runWithoutDraftEditSignal: RunWithoutDraftEditSignal;
}) {
  const {
    pendingOwnSave,
    latestSearchPreferencesRef,
    seenSearchPreferencesContentFingerprintRef,
    pendingCanonicalSearchPreferencesRef,
  } = baseline;
  const {
    applyBackgroundConflictSurface,
    backgroundConflictSurfacesRef,
    setValidationMessage,
    setBackgroundMergeNotice,
  } = notices;
  useEffect(() => {
    const incomingPreferencesFingerprint = buildOrderedContentFingerprint(
      input.searchPreferences,
    );
    const preferencesChangedSinceSeen =
      incomingPreferencesFingerprint !==
      seenSearchPreferencesContentFingerprintRef.current;
    // Only an edited form can be echoing its own save.
    const draftPreferencesValues = preferencesForm.getValues();
    const isSavedPreferencesDraftEcho =
      preferencesForm.formState.isDirty &&
      [
        latestSearchPreferencesRef.current,
        pendingCanonicalSearchPreferencesRef.current,
      ]
        .map(
          (preferences) =>
            buildSearchPreferencesPayload(preferences, draftPreferencesValues)
              .payload,
        )
        .some(
          (payload) =>
            payload !== undefined &&
            buildOrderedContentFingerprint(payload) ===
              incomingPreferencesFingerprint,
        );

    seenSearchPreferencesContentFingerprintRef.current =
      incomingPreferencesFingerprint;
    pendingCanonicalSearchPreferencesRef.current = input.searchPreferences;

    if (isSavedPreferencesDraftEcho) {
      pendingOwnSave.current.goals = null;
      latestSearchPreferencesRef.current = input.searchPreferences;
      runWithoutDraftEditSignal(() =>
        preferencesForm.reset(
          createSearchPreferencesEditorValues(input.searchPreferences),
          { keepValues: true },
        ),
      );
      applyBackgroundConflictSurface("preferences", false);
      setValidationMessage(null);
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.profile,
          null,
        ),
      );
      return;
    }

    if (!preferencesChangedSinceSeen) {
      return;
    }

    if (!preferencesForm.formState.isDirty) {
      pendingOwnSave.current.goals = null;
      latestSearchPreferencesRef.current = input.searchPreferences;
      runWithoutDraftEditSignal(() =>
        preferencesForm.reset(
          createSearchPreferencesEditorValues(input.searchPreferences),
        ),
      );
      applyBackgroundConflictSurface("preferences", false);
      setValidationMessage(null);
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.profile,
          null,
        ),
      );
      return;
    }

    const preferencesMergeOutcome = mergeDirtyEditorValues(
      createSearchPreferencesEditorValues(input.searchPreferences),
      draftPreferencesValues,
      preferencesForm.formState.dirtyFields,
    );

    if (
      preferencesMergeOutcome.status === "conflict" ||
      conflictsWithDirtyEdit(
        {
          before: createSearchPreferencesEditorValues(
            latestSearchPreferencesRef.current,
          ),
          incoming: createSearchPreferencesEditorValues(
            input.searchPreferences,
          ),
          draft: draftPreferencesValues,
          ownSave: pendingOwnSave.current.goals
            ? createSearchPreferencesEditorValues(pendingOwnSave.current.goals)
            : undefined,
        },
        preferencesForm.formState.dirtyFields,
      )
    ) {
      applyBackgroundConflictSurface("preferences", true);
      setBackgroundMergeNotice(backgroundConflictNoticeMessage);
      return;
    }

    latestSearchPreferencesRef.current = input.searchPreferences;
    runWithoutDraftEditSignal(() =>
      preferencesForm.reset(
        preferencesMergeOutcome.value as SearchPreferencesEditorValues,
        { keepDirty: true },
      ),
    );
    applyBackgroundConflictSurface("preferences", false);
    setValidationMessage(null);
    setBackgroundMergeNotice(
      resolvedBackgroundMergeNotice(
        backgroundConflictSurfacesRef.current.profile,
        backgroundMergedNoticeMessage,
      ),
    );
  }, [
    applyBackgroundConflictSurface,
    input.searchPreferences,
    preferencesForm,
  ]);
}
