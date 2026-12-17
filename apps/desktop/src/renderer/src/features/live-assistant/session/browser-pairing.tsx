import { LIVE_TAB_AUDIO, type LiveMeetingTabAction } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { useLiveValue } from "../state/live-store";

function TabCounts() {
  const tabs = useLiveValue((v) => v.meetingOptions?.tabs);
  return tabs
    ? " · " +
        Object.entries(tabs)
          .map(([name, count]) => name + " (" + count + ")")
          .join(", ")
    : null;
}
export function BrowserPairing() {
  const pairing = useLiveValue((view) => !!view.meetingOptions?.pairingUntil);
  const audio = useLiveValue(
    ({ settings: { capture } }) =>
      capture.systemAudio && capture.application?.id === LIVE_TAB_AUDIO.id,
  );
  const paused = useLiveValue((view) => view.session?.status !== "active");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function act(action: LiveMeetingTabAction) {
    setError("");
    setPending(true);
    try {
      await window.nestor.liveAssistant.meetingTab(action);
    } catch {
      setError(
        action === "folder"
          ? "Couldn’t open the extension folder."
          : "Check that Browser Companion is up to date, paired and pinned in Job Finder settings.",
      );
    } finally {
      setPending(false);
    }
  }
  if (paused) return null;
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer font-medium">
        Connect browser tab
        <TabCounts />
      </summary>
      <div className="mt-1 grid gap-2">
        <p className="text-muted-foreground">
          Keep screenshots on one Meet, Teams or Zoom tab while you work
          elsewhere.{" "}
          {audio
            ? "Call audio comes only from this tab."
            : "Your call audio source stays the same."}
        </p>
        {pairing ? (
          <p role="status">
            Within two minutes, click Nestor Browser Companion in the toolbar on
            your meeting tab. Click it again to disconnect.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-1">
          <Button
            size="xs"
            variant="secondary"
            disabled={pending}
            onClick={() => void act("connect")}
          >
            {pending
              ? "Connecting…"
              : pairing
                ? "Restart selection"
                : audio
                  ? "Choose tab with audio"
                  : "Choose meeting tab"}
          </Button>
          {pairing ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void act("cancel")}
            >
              Cancel
            </Button>
          ) : null}
        </div>
        <BrowserSetup open={() => void act("folder")} />
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </details>
  );
}

function BrowserSetup({ open }: { open: () => void }) {
  return (
    <details className="text-muted-foreground">
      <summary className="cursor-pointer">Set up Chrome or Edge</summary>
      <p className="my-1">
        In Extensions, turn on Developer mode. Choose Load unpacked and select
        this folder. Pair once under Job Finder settings → Where searches and
        applications run. Requires Chrome or Edge 125 or newer.
      </p>
      <Button variant="outline" size="xs" onClick={open}>
        Open extension folder
      </Button>
    </details>
  );
}
