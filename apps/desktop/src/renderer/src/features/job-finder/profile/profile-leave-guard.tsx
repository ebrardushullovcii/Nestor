import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker, type Location } from "react-router-dom";
import {
  JobFinderUnsavedChangesDialog,
  type JobFinderLeaveConfirmation,
} from "@renderer/pages/job-finder-unsaved-changes-dialog";
import { applyJobFinderWindowCloseGuard } from "@renderer/pages/job-finder-window-close-guard";

const PROFILE_PATH = "/job-finder/profile";

/** Profile tab and focus changes keep the same form mounted, with its draft. */
function keepsForm(current: Location, next: Location): boolean {
  if (current.pathname !== next.pathname) return false;
  if (current.search === next.search) return true;
  if (current.pathname !== PROFILE_PATH) return false;
  const rest = (search: string) => {
    const params = new URLSearchParams(search);
    params.delete("section");
    params.delete("focus");
    params.sort();
    return params.toString();
  };
  return rest(current.search) === rest(next.search);
}

/**
 * Asks before a route change or a window close would drop unsaved Profile or
 * setup edits, or interrupt a save, and offers Save, Discard and Stay.
 * Renders the dialog; mount it once per screen.
 */
export function ProfileLeaveGuard(props: {
  dirty: boolean;
  /** What is saving now, named for the dialog; null when nothing is. */
  saving: string | null;
  /**
   * Saves the unsaved edits now; resolves false when they could not be saved
   * (the screen shows why). Without it, Save can only wait for a save
   * already under way.
   */
  onSave?: () => Promise<boolean>;
  /** Called right before leaving when the person explicitly chooses to discard. */
  onDiscard?: () => void;
}) {
  const confirmation = useMemo<JobFinderLeaveConfirmation | null>(() => {
    const reasons = [
      ...(props.dirty ? ["Unsaved profile or setup changes"] : []),
      ...(props.saving ? [`${props.saving} is still saving`] : []),
    ];
    return reasons.length
      ? {
          title: "Leave this page?",
          description: "Save your changes before you go, or discard them.",
          reasons,
        }
      : null;
  }, [props.dirty, props.saving]);
  const current = useRef(confirmation);
  current.current = confirmation;
  const latest = useRef(props);
  latest.current = props;

  // Save waits for a save already under way to land before deciding.
  const landed = useRef<(() => void)[]>([]);
  useEffect(() => {
    if (!props.saving)
      for (const resolve of landed.current.splice(0)) resolve();
  }, [props.saving]);
  const saveBeforeLeaving = useCallback(async (): Promise<boolean> => {
    if (latest.current.saving)
      await new Promise<void>((resolve) => landed.current.push(resolve));
    if (!latest.current.dirty) return true;
    const save = latest.current.onSave;
    return save ? await save().catch(() => false) : false;
  }, []);

  useEffect(() => {
    applyJobFinderWindowCloseGuard(confirmation, saveBeforeLeaving);
  }, [confirmation, saveBeforeLeaving]);
  useEffect(() => () => applyJobFinderWindowCloseGuard(null), []);

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      current.current !== null && !keepsForm(currentLocation, nextLocation),
  );
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  // Once the person pressed Save, only that Save's own result lets the
  // navigation through: mid-save the screen can briefly report nothing
  // unsaved (an error cleared before the retry is written), and a failed
  // Save must keep the dialog up.
  const savePressed = useRef(false);
  const [asking, setAsking] = useState<JobFinderLeaveConfirmation | null>(null);
  useEffect(() => {
    if (blocker.state !== "blocked") {
      savePressed.current = false;
      setAsking(null);
      return;
    }
    // A save that finished while the navigation was parked, or while the
    // dialog was up, leaves nothing to protect; let the navigation through.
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
          latest.current.onDiscard?.();
          blocker.proceed();
        }
      }}
      onSave={async () => {
        savePressed.current = true;
        const saved = await saveBeforeLeaving();
        // The navigation may already have gone through once nothing was
        // left to protect.
        if (saved && blockerRef.current.state === "blocked")
          blockerRef.current.proceed();
        return saved;
      }}
    />
  );
}
