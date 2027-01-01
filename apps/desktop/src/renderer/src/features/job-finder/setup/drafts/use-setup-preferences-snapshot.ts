import { buildOrderedContentFingerprint } from "../../profile/editing/drafts/use-profile-form-baselines";
import { useEffect, useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import type { JobSearchPreferences } from "@nestor/contracts";
import {
  buildSearchPreferencesPayload,
  createSearchPreferencesEditorValues,
  type SearchPreferencesEditorValues,
} from "../../profile/editing/profile-editor";

import {
  mergeDirtyEditorValues,
  conflictsWithDirtyEdit,
} from "../../profile/editing/drafts/profile-dirty-editor-merge";
import type { useSetupBackgroundNotice } from "../import-review/use-setup-background-notice";
import type { useSetupSaveEcho } from "./use-setup-save-echo";

export type SyncTools = {
  save: ReturnType<typeof useSetupSaveEcho>;
  background: ReturnType<typeof useSetupBackgroundNotice>;
  runWithoutDraftEditSignal: <T>(run: () => T) => T;
};

export function useSetupPreferencesSnapshot(
  searchPreferences: JobSearchPreferences,
) {
  const latestSearchPreferencesRef = useRef(searchPreferences);
  const [initialFingerprint] = useState(() =>
    buildOrderedContentFingerprint(searchPreferences),
  );
  const seenSearchPreferencesContentFingerprintRef = useRef(initialFingerprint);
  const pendingCanonicalSearchPreferencesRef = useRef(searchPreferences);
  return {
    latestSearchPreferencesRef,
    seenSearchPreferencesContentFingerprintRef,
    pendingCanonicalSearchPreferencesRef,
  };
}

export function useSyncSetupPreferences(
  searchPreferences: JobSearchPreferences,
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>,
  snapshot: ReturnType<typeof useSetupPreferencesSnapshot>,
  tools: SyncTools,
) {
  const {
    latestSearchPreferencesRef,
    seenSearchPreferencesContentFingerprintRef,
    pendingCanonicalSearchPreferencesRef,
  } = snapshot;

  const { save, background, runWithoutDraftEditSignal } = tools;
  const { ownSaveRef, inFlightOwnSaveRef } = save;
  const { applyBackgroundConflictSurface } = background;
  useEffect(() => {
    const ownSave = inFlightOwnSaveRef.current.preferences;
    const incomingPreferencesFingerprint =
      buildOrderedContentFingerprint(searchPreferences);
    const preferencesChangedSinceSeen =
      incomingPreferencesFingerprint !==
      seenSearchPreferencesContentFingerprintRef.current;
    // Only an edited form can be echoing its own save. Building and checking
    // both payloads cost 30-45 ms on every visit to Profile, edited or not.
    const draftPreferencesValues = preferencesForm.getValues();
    const isEchoOfSavedPayload = () => {
      const savedPreferencesPayload = buildSearchPreferencesPayload(
        latestSearchPreferencesRef.current,
        draftPreferencesValues,
      ).payload;
      const pendingCanonicalPreferencesPayload = buildSearchPreferencesPayload(
        pendingCanonicalSearchPreferencesRef.current,
        draftPreferencesValues,
      ).payload;
      return [savedPreferencesPayload, pendingCanonicalPreferencesPayload]
        .filter((payload) => payload !== undefined)
        .some(
          (payload) =>
            buildOrderedContentFingerprint(payload) ===
            incomingPreferencesFingerprint,
        );
    };
    const ownPreferences = ownSaveRef.current.preferences;
    const ownPreferencesOverlay = ownPreferences
      ? mergeDirtyEditorValues(
          createSearchPreferencesEditorValues(searchPreferences),
          createSearchPreferencesEditorValues(ownPreferences),
          preferencesForm.formState.dirtyFields,
        )
      : null;
    const isSavedPreferencesDraftEcho =
      preferencesForm.formState.isDirty &&
      (isEchoOfSavedPayload() ||
        (preferencesChangedSinceSeen &&
          ownPreferencesOverlay?.status === "merged" &&
          buildOrderedContentFingerprint(ownPreferencesOverlay.value) ===
            buildOrderedContentFingerprint(
              createSearchPreferencesEditorValues(searchPreferences),
            )));

    seenSearchPreferencesContentFingerprintRef.current =
      incomingPreferencesFingerprint;
    pendingCanonicalSearchPreferencesRef.current = searchPreferences;

    const adoptClean = () => {
      ownSaveRef.current.preferences = null;
      inFlightOwnSaveRef.current.preferences = null;
      latestSearchPreferencesRef.current = searchPreferences;
      runWithoutDraftEditSignal(() =>
        preferencesForm.reset(
          createSearchPreferencesEditorValues(searchPreferences),
        ),
      );
      background.adopted("preferences", "clear");
    };
    if (isSavedPreferencesDraftEcho) {
      adoptClean();
      return;
    }

    if (!preferencesChangedSinceSeen) {
      return;
    }

    if (!preferencesForm.formState.isDirty) {
      adoptClean();
      return;
    }

    const incomingPreferencesValues =
      createSearchPreferencesEditorValues(searchPreferences);
    const preferencesMergeOutcome = mergeDirtyEditorValues(
      incomingPreferencesValues,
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
          incoming: incomingPreferencesValues,
          draft: draftPreferencesValues,
          ownSave: ownSave && createSearchPreferencesEditorValues(ownSave),
        },
        preferencesForm.formState.dirtyFields,
      )
    ) {
      background.blocked("preferences");
      return;
    }

    inFlightOwnSaveRef.current.preferences = null;
    latestSearchPreferencesRef.current = searchPreferences;
    runWithoutDraftEditSignal(() =>
      preferencesForm.reset(
        preferencesMergeOutcome.value as SearchPreferencesEditorValues,
        { keepDirty: true },
      ),
    );
    background.adopted("preferences", "merged");
  }, [applyBackgroundConflictSurface, searchPreferences, preferencesForm]);

  // A successful save can normalize to canonical data (e.g. whitespace-only
  // edits). Clear its dirty state even when no snapshot echoes it.
  function reconcile(preferences: JobSearchPreferences) {
    if (
      ownSaveRef.current.preferences === preferences &&
      preferencesForm.formState.isDirty &&
      buildOrderedContentFingerprint(preferences) ===
        buildOrderedContentFingerprint(
          pendingCanonicalSearchPreferencesRef.current,
        )
    ) {
      ownSaveRef.current.preferences = null;
      inFlightOwnSaveRef.current.preferences = null;
      latestSearchPreferencesRef.current =
        pendingCanonicalSearchPreferencesRef.current;
      runWithoutDraftEditSignal(() =>
        preferencesForm.reset(
          createSearchPreferencesEditorValues(
            pendingCanonicalSearchPreferencesRef.current,
          ),
        ),
      );
      background.adopted("preferences", "clear");
    }
  }

  function discard() {
    runWithoutDraftEditSignal(() =>
      preferencesForm.reset(
        createSearchPreferencesEditorValues(searchPreferences),
      ),
    );
    latestSearchPreferencesRef.current = searchPreferences;
  }

  return { discard, reconcile };
}
