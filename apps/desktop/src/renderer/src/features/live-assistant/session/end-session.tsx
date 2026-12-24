import type { LiveSession } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Dialog } from "@renderer/components/ui/dialog";
import { pressed } from "../shell/pressed";
import { useLiveValue } from "../state/live-store";
import { ENDING_NOTE } from "./hearing";

export function EndSession({
  session,
  close,
}: {
  session: LiveSession;
  close: () => void;
}) {
  const [keep, setKeep] = useState(false);
  const pinned = useLiveValue((view) => view.pinned);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const end = async () => {
    if (pending) return;
    setPending(true);
    try {
      await window.nestor.liveAssistant.endSession({
        sessionId: session.id,
        closePins: !keep,
      });
    } catch {
      setFailed(true);
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      size="sm"
      className="gap-3 p-4 [@media(max-height:340px)]:gap-2 [@media(max-height:340px)]:p-3"
      title="End this call?"
      // Else a double click on what opened it closes it again.
      ignoreOutside
      onClose={() => {
        if (!pending) close();
      }}
      footer={
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            pending={pending}
            onClick={pressed(() => void end())}
          >
            End call
          </Button>
        </>
      }
    >
      <div className="grid gap-2 text-sm">
        <p aria-live="polite">
          {pending
            ? ENDING_NOTE
            : "Nestor stops listening and saves the call. Your meeting stays open."}
        </p>
        {pinned ? (
          <label className="flex min-h-6 items-center gap-2">
            <Checkbox
              checked={keep}
              disabled={pending}
              onCheckedChange={(value) => setKeep(value === true)}
            />
            Keep pinned notes open
          </label>
        ) : null}
        {failed ? (
          <p role="alert" className="text-destructive">
            Couldn’t end the call. Try again.
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
