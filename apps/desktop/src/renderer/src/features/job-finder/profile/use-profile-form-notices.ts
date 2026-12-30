import { useCallback, useEffect, useRef, useState } from "react";
import type { ProfileForm, PreferencesForm } from "./profile-form-types";

export const backgroundMergedNoticeMessage =
  "Profile was updated in the background. Your unsaved edits were kept; review the merged fields before saving.";

export const backgroundConflictNoticeMessage =
  "Changes were made in the background that could not be merged with your unsaved edits. Discard your edits to load the latest saved data, or save to overwrite the background changes.";

type ProfileEditorSurface = "profile" | "preferences";

type BackgroundConflictSurfaces = Record<ProfileEditorSurface, boolean>;

// Notice shown when one surface resolves its own background update: while any
// other surface still has an outstanding conflict, keep surfacing the conflict
// instruction so the visible choice matches the actual background state
// instead of a stale "merged successfully" message.
export function resolvedBackgroundMergeNotice(
  otherSurfaceConflicted: boolean,
  resolvedNotice: string | null,
): string | null {
  return otherSurfaceConflicted
    ? backgroundConflictNoticeMessage
    : resolvedNotice;
}

export function useProfileFormNotices() {
  const [validationMessage, setValidationMessage] = useState<string | null>(
    null,
  );
  // One non-error status notice per surface while a background canonical
  // update was merged under kept dirty edits.
  const [backgroundMergeNotice, setBackgroundMergeNotice] = useState<
    string | null
  >(null);
  // An aborted merge marks its own editor surface conflicted until the draft
  // is discarded, an own-save echo lands, or a later snapshot adopts cleanly.
  // Tracking is per surface because one surface can resolve while the other
  // stays conflicted; the combined flag keeps the discard-and-reload
  // affordance visible whenever any conflict is outstanding.
  const [backgroundConflictSurfaces, setBackgroundConflictSurfaces] =
    useState<BackgroundConflictSurfaces>({
      preferences: false,
      profile: false,
    });
  const backgroundConflictSurfacesRef = useRef<BackgroundConflictSurfaces>({
    preferences: false,
    profile: false,
  });
  // Ref-first update so effects running in the same commit read the other
  // surface's conflict state without waiting for a render.
  const applyBackgroundConflictSurface = useCallback(
    (surface: ProfileEditorSurface, active: boolean) => {
      const next = {
        ...backgroundConflictSurfacesRef.current,
        [surface]: active,
      };
      backgroundConflictSurfacesRef.current = next;
      setBackgroundConflictSurfaces(next);
    },
    [],
  );

  return {
    validationMessage,
    setValidationMessage,
    backgroundMergeNotice,
    setBackgroundMergeNotice,
    backgroundConflictSurfaces,
    backgroundConflictSurfacesRef,
    applyBackgroundConflictSurface,
  };
}

export type ProfileFormNotices = ReturnType<typeof useProfileFormNotices>;

export function useClearProfileValidation(
  profileForm: ProfileForm,
  preferencesForm: PreferencesForm,
  validationMessage: string | null,
  setValidationMessage: ProfileFormNotices["setValidationMessage"],
) {
  // A rejected save's message must not outlive the correction: the moment
  // either form changes again, the footer stops claiming the data is invalid.
  useEffect(() => {
    if (!validationMessage) {
      return undefined;
    }
    const subscriptions = [
      profileForm.watch(() => setValidationMessage(null)),
      preferencesForm.watch(() => setValidationMessage(null)),
    ];
    return () => {
      for (const subscription of subscriptions) {
        subscription.unsubscribe();
      }
    };
  }, [validationMessage, profileForm, preferencesForm]);
}
