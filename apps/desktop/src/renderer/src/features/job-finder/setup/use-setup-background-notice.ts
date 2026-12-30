import { useCallback, useRef, useState } from "react";

const backgroundMergedNoticeMessage =
  "Profile was updated in the background. Your unsaved edits were kept; review the merged fields before saving.";
const backgroundConflictNoticeMessage =
  "Changes were made in the background that could not be merged with your unsaved edits. Discard your edits to load the latest saved data, or save to overwrite the background changes.";

type ProfileEditorSurface = "profile" | "preferences";
type BackgroundConflictSurfaces = Record<ProfileEditorSurface, boolean>;

// Notice shown when one surface resolves its own background update: while any
// other surface still has an outstanding conflict, keep surfacing the conflict
// instruction so the visible choice matches the actual background state
// instead of a stale "merged successfully" message.
function resolvedBackgroundMergeNotice(
  otherSurfaceConflicted: boolean,
  resolvedNotice: string | null,
): string | null {
  return otherSurfaceConflicted
    ? backgroundConflictNoticeMessage
    : resolvedNotice;
}

export function useSetupBackgroundNotice(
  setValidationMessage: (message: string | null) => void,
) {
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

  function blocked(surface: ProfileEditorSurface) {
    applyBackgroundConflictSurface(surface, true);
    setBackgroundMergeNotice(backgroundConflictNoticeMessage);
  }

  function adopted(
    surface: ProfileEditorSurface,
    notice: "merged" | "clear" | "keep",
  ) {
    applyBackgroundConflictSurface(surface, false);
    setValidationMessage(null);
    if (notice === "keep") return;

    const otherSurface = surface === "profile" ? "preferences" : "profile";
    setBackgroundMergeNotice(
      resolvedBackgroundMergeNotice(
        backgroundConflictSurfacesRef.current[otherSurface],
        notice === "merged" ? backgroundMergedNoticeMessage : null,
      ),
    );
  }

  function clear() {
    applyBackgroundConflictSurface("profile", false);
    applyBackgroundConflictSurface("preferences", false);
    setValidationMessage(null);
    setBackgroundMergeNotice(null);
  }

  return {
    message: backgroundMergeNotice,
    conflicted:
      backgroundConflictSurfaces.preferences ||
      backgroundConflictSurfaces.profile,
    blocked,
    adopted,
    clear,
    applyBackgroundConflictSurface,
  };
}
