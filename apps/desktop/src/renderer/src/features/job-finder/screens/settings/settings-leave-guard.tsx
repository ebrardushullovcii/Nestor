import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  UNSAFE_DataRouterContext as DataRouterContext,
  useBlocker,
  type Location,
} from "react-router-dom";
import { RetryKeptRoute } from "@renderer/pages/job-finder-kept-routes";
import { KeptRouteVisibilityContext } from "@renderer/features/job-finder/lib/kept-route-visibility";
import {
  JobFinderUnsavedChangesDialog,
  type JobFinderLeaveConfirmation,
} from "@renderer/pages/job-finder-unsaved-changes-dialog";
import { applyJobFinderWindowCloseGuard } from "@renderer/pages/job-finder-window-close-guard";
import type { SettingsDirtySection } from "./settings-dirty-sections";

/** Hash-only jumps inside Settings keep the screen mounted with its drafts. */
function keepsSettingsScreen(current: Location, next: Location): boolean {
  return current.pathname === next.pathname && current.search === next.search;
}

function SettingsRouteBlocker(props: {
  confirmation: JobFinderLeaveConfirmation | null;
  saveBeforeLeaving: () => Promise<boolean>;
}) {
  const { confirmation, saveBeforeLeaving } = props;
  const retryKeptRoute = useContext(RetryKeptRoute);
  const visibility = useContext(KeptRouteVisibilityContext);
  const current = useRef(confirmation);
  current.current = confirmation;

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !visibility.isHidden() &&
      current.current !== null &&
      !keepsSettingsScreen(currentLocation, nextLocation),
  );
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;

  // Once Save is pressed, only that Save's own outcome lets navigation proceed.
  const savePressed = useRef(false);
  const [asking, setAsking] = useState<JobFinderLeaveConfirmation | null>(null);

  useEffect(() => {
    if (blocker.state !== "blocked") {
      savePressed.current = false;
      setAsking(null);
      return;
    }
    if (!confirmation) {
      if (!savePressed.current) blocker.proceed();
      return;
    }
    setAsking(confirmation);
  }, [blocker, confirmation]);

  return (
    <JobFinderUnsavedChangesDialog
      confirmation={asking}
      onStay={() => {
        if (blocker.state === "blocked") blocker.reset();
      }}
      onLeaveWithoutSaving={() => {
        if (blocker.state === "blocked") {
          blocker.proceed();
          // Settings stays mounted while clean; remount it when discarding
          // unsaved drafts so stale inputs never linger on the next visit.
          retryKeptRoute?.();
        }
      }}
      onSave={async () => {
        savePressed.current = true;
        const saved = await saveBeforeLeaving();
        if (saved && blockerRef.current.state === "blocked") {
          blockerRef.current.proceed();
        }
        return saved;
      }}
    />
  );
}

/**
 * Protects unsaved Settings edits (such as AI provider/routing changes, an
 * unsaved API key, a failed autosave, or an invalid pacing input) against
 * silent loss on route navigation or window close.
 */
export function SettingsLeaveGuard(props: {
  bypass?: boolean;
  dirtySections: readonly SettingsDirtySection[];
}) {
  const { bypass = false, dirtySections } = props;
  const dataRouter = useContext(DataRouterContext);

  const confirmation = useMemo<JobFinderLeaveConfirmation | null>(() => {
    if (bypass || dirtySections.length === 0) return null;
    const reasons = dirtySections.map((section) =>
      section.isSaving
        ? `${section.label} is still saving`
        : (section.dirtyReason ?? `Unsaved changes in ${section.label}`),
    );
    return {
      title: "Leave Settings?",
      description: "Save your changes before you go, or discard them.",
      reasons,
    };
  }, [bypass, dirtySections]);

  const sectionsRef = useRef(dirtySections);
  sectionsRef.current = dirtySections;
  const anySaving = dirtySections.some((section) => section.isSaving);
  const landed = useRef<(() => void)[]>([]);
  useEffect(() => {
    if (!anySaving) {
      for (const resolve of landed.current.splice(0)) resolve();
    }
  }, [anySaving]);

  const saveBeforeLeaving = useCallback(async (): Promise<boolean> => {
    if (sectionsRef.current.some((section) => section.isSaving)) {
      await new Promise<void>((resolve) => landed.current.push(resolve));
    }
    const pending = sectionsRef.current;
    if (pending.length === 0) return true;
    if (pending.some((section) => section.isSaveDisabled)) return false;

    for (const section of pending) {
      try {
        const result = await section.save();
        if (result === false) return false;
      } catch {
        return false;
      }
    }
    return true;
  }, []);

  useEffect(() => {
    applyJobFinderWindowCloseGuard(confirmation, saveBeforeLeaving);
  }, [confirmation, saveBeforeLeaving]);
  useEffect(() => () => applyJobFinderWindowCloseGuard(null), []);

  if (!dataRouter) return null;
  return (
    <SettingsRouteBlocker
      confirmation={confirmation}
      saveBeforeLeaving={saveBeforeLeaving}
    />
  );
}
