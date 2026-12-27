import { useState } from "react";
import { useBlocker } from "react-router-dom";
import { Dialog } from "@renderer/components/ui/dialog";
import { Button } from "@renderer/components/ui/button";
import type { LiveViewState } from "../state/apply-live-event";

/** The workspace owns the audio streams. Leaving it unmounts both sources. */
export function CallLeaveGuard({ view }: { view: LiveViewState }) {
  const { session, settings, status } = view;
  const listening =
    session?.status === "active" &&
    status.transcription.ready &&
    (settings.capture.microphone || settings.capture.systemAudio);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      listening && currentLocation.pathname !== nextLocation.pathname,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  if (blocker.state !== "blocked") return null;
  const stay = () => {
    if (pending) return;
    setError(false);
    blocker.reset();
  };
  const leave = async () => {
    setPending(true);
    try {
      if (session && listening)
        await window.nestor.liveAssistant.pauseForSwitch(session.id);
      blocker.proceed();
    } catch {
      setError(true);
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      title="Pause transcription and switch?"
      size="sm"
      onClose={stay}
      description="Audio stops when you leave Live Assistant. Return here to resume the call. Your pinned windows stay open."
      footer={
        <>
          <Button size="sm" variant="soft" onClick={stay} disabled={pending}>
            Stay on call
          </Button>
          <Button size="sm" onClick={() => void leave()} pending={pending}>
            Pause and switch
          </Button>
        </>
      }
    >
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t pause the call. Please try again.
        </p>
      ) : null}
    </Dialog>
  );
}
