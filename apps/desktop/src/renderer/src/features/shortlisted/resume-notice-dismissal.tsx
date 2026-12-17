import { X } from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";

import { Button } from "@renderer/components/ui/button";

/**
 * Notices in the resume pane the person closed with their ×, for this
 * session. Each is filed under a key naming that exact notice: the job (or
 * employer), what it says, and the event behind it (the failure's time, the
 * draft, the open Needs you count). A notice that changes, or a new one,
 * has a new key and shows again; closing one never hides the next problem.
 * Kept outside the pane, so switching jobs and coming back keeps it closed.
 */
const dismissed = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readVersion() {
  return version;
}

export function useResumeNoticeDismissals() {
  // Re-renders the pane when any notice is closed.
  useSyncExternalStore(subscribe, readVersion, readVersion);
  const isDismissed = useCallback(
    (key: string | null) => key !== null && dismissed.has(key),
    [],
  );
  const dismiss = useCallback((key: string) => {
    if (dismissed.has(key)) return;
    dismissed.add(key);
    version += 1;
    for (const listener of listeners) listener();
  }, []);
  return { isDismissed, dismiss };
}

/** Tests start from no closed notices. */
export function resetResumeNoticeDismissals() {
  dismissed.clear();
  version += 1;
  for (const listener of listeners) listener();
}

/** The × on a resume pane notice, as on Shortlisted's own notices. */
export function ResumeNoticeDismissButton(props: {
  /** What the notice is, after "Dismiss": "stale resume notice". */
  label: string;
  onDismiss: () => void;
}) {
  return (
    <Button
      aria-label={`Dismiss ${props.label}`}
      className="shrink-0"
      data-resume-notice-dismiss
      onClick={props.onDismiss}
      size="icon-xs"
      title="Dismiss"
      type="button"
      variant="ghost"
    >
      <X aria-hidden="true" />
    </Button>
  );
}
