import { useState } from "react";
import { Eye, EyeOff, Pause, Play, Settings2, Square } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Dialog } from "@renderer/components/ui/dialog";
import type { LiveViewState } from "../state/apply-live-event";
import { QuestionMode } from "./question-mode";

type Props = { view: LiveViewState };
type Panel = "settings" | "end" | null;

function QuickActions({ view, close }: Props & { close: () => void }) {
  const [error, setError] = useState("");
  const paused = view.session?.status === "paused";
  const hidden = view.layerHidden;
  const shortcut = view.status.hotkeyConflicts.some(
    (c) => c.action === "toggle_layer",
  )
    ? null
    : view.settings.hotkeys.toggle_layer;
  const act = async (action: "toggle_pause" | "toggle_layer") => {
    setError("");
    try {
      await window.nestor.liveAssistant.runAction(action);
      if (action === "toggle_layer") close();
    } catch {
      setError("Return to Live Assistant and try again.");
    }
  };
  return (
    <div className="grid gap-3 text-sm">
      <div className="grid gap-2">
        <h3 className="font-medium">Spoken questions</h3>
        <QuestionMode mode={view.settings.questions.mode} showHint />
      </div>
      <div className="grid gap-2 border-t border-(--surface-panel-border) pt-3">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void act("toggle_pause")}
        >
          {paused ? <Play /> : <Pause />}
          {paused ? "Resume transcription" : "Pause transcription"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void act("toggle_layer")}
        >
          {hidden ? <Eye /> : <EyeOff />}
          {hidden ? "Restore popups" : "Hide assistant"}
        </Button>
        <p className="text-xs leading-5 text-foreground-soft">
          This minimizes Live Assistant and hides all popups. It won’t pause
          transcription.{" "}
          {shortcut
            ? "Press " + shortcut + " to restore."
            : "Reopen Nestor to restore popups."}
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function EndSession({
  view,
  close,
}: {
  view: Pick<LiveViewState, "settings" | "session" | "layerHidden">;
  close: () => void;
}) {
  const [keep, setKeep] = useState(
    view.settings.popup.keepPinsAfterCall && !view.layerHidden,
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const end = async () => {
    if (!view.session || pending) return;
    setPending(true);
    try {
      await window.nestor.liveAssistant.endSession({
        sessionId: view.session.id,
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
      title="End Live Assistant?"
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
            onClick={() => void end()}
          >
            End session
          </Button>
        </>
      }
    >
      <div className="grid gap-2 text-sm">
        <p>
          Stop transcription, close the live popup and save to History. Your
          meeting stays open.
        </p>
        <label className="flex items-center gap-2">
          <Checkbox
            checked={keep}
            disabled={pending}
            onCheckedChange={(value) => setKeep(value === true)}
          />
          Keep pinned windows open
        </label>
        {failed ? (
          <p role="alert" className="text-destructive">
            Couldn’t end the session. Try again.
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

export function QuickSettings({ view }: Props) {
  const [panel, show] = useState<Panel>(null);
  if (!view.session) return null;
  const close = () => show(null);
  const endButton = (
    <Button size="sm" variant="destructive" onClick={() => show("end")}>
      <Square /> End call
    </Button>
  );
  return (
    <>
      <Button
        size="icon-sm"
        variant="ghost"
        title="Quick settings"
        aria-label="Quick settings"
        onClick={() => show("settings")}
      >
        <Settings2 />
      </Button>
      {endButton}
      {panel === "end" ? (
        <EndSession view={view} close={close} />
      ) : (
        <Dialog
          open={panel === "settings"}
          title="Quick settings"
          size="sm"
          className="max-w-sm gap-3 p-4"
          onClose={close}
          footer={endButton}
        >
          <QuickActions view={view} close={close} />
        </Dialog>
      )}
    </>
  );
}
