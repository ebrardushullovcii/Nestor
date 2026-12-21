import type { LiveMeetingWindow, LiveMeetingState } from "@nestor/contracts";
import { useState } from "react";
import { Monitor, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { BrowserPairing } from "./browser-pairing";
import { useLiveValue } from "../state/live-store";

const bridge = () => window.nestor.liveAssistant;
export function WindowChooser() {
  const meeting = useLiveValue((view) => view.meeting);
  const pairing = useLiveValue((view) => !!view.meetingOptions?.pairingUntil);
  const { choices, setChoices, error, busy, list, select } = useWindowChoices();
  const detail = error || meeting?.detail;

  return (
    <div className="grid min-w-0 gap-1">
      <SourceButton
        meeting={meeting}
        busy={busy}
        list={list}
        disconnect={() => void select(null)}
      />
      {!meeting && !choices ? <Suggestions select={select} /> : null}
      {choices?.length ? (
        <Choices
          choices={choices}
          select={select}
          cancel={() => setChoices(undefined)}
        />
      ) : null}
      {detail ? <span role="alert">{detail}</span> : null}
      <span className="text-muted-foreground">
        {pairing
          ? "Screenshots wait until you choose a tab or cancel."
          : sourceHint(meeting?.kind)}
      </span>
      {!meeting ? <BrowserPairing /> : null}
    </div>
  );
}

function Choices({
  choices,
  select,
  cancel,
}: {
  choices: readonly LiveMeetingWindow[];
  select: (token: string) => Promise<void>;
  cancel: () => void;
}) {
  return (
    <div className="grid max-h-32 overflow-y-auto rounded-md border border-(--surface-panel-border)">
      {choices.map(({ token, title }) => (
        <button
          key={token}
          type="button"
          className="truncate px-2 py-1.5 text-left hover:bg-foreground/10 focus-ring"
          title={title}
          onClick={() => void select(token)}
        >
          {title}
        </button>
      ))}
      <Button type="button" variant="ghost" size="xs" onClick={cancel}>
        Cancel
      </Button>
    </div>
  );
}
function useWindowChoices() {
  const [choices, setChoices] = useState<readonly LiveMeetingWindow[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function list() {
    setError("");
    setBusy(true);
    try {
      const sources = await bridge().listMeetingWindows();
      setChoices(sources);
      if (!sources.length)
        setError("No visible windows. Check screen recording access.");
    } catch {
      setError("Couldn’t list windows. Check screen recording access.");
    } finally {
      setBusy(false);
    }
  }
  async function select(token: string | null) {
    setError("");
    try {
      await bridge().selectMeetingWindow(token);
      setChoices(undefined);
    } catch {
      setError("Refresh the list and select a window again.");
    }
  }
  return { choices, setChoices, error, busy, list, select };
}
function Suggestions({ select }: { select: (token: string) => Promise<void> }) {
  const suggested = useLiveValue((view) => view.meetingOptions?.suggestions);
  return (
    <>
      {suggested?.length ? (
        <div className="grid min-w-0 gap-1">
          <span className="text-muted-foreground">Suggested windows</span>
          {suggested.map(({ token, title }) => (
            <Button
              key={token}
              variant="secondary"
              className="min-w-0 justify-start"
              size="xs"
              title={title}
              onClick={() => void select(token)}
            >
              <span className="truncate">Connect · {title}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );
}
function sourceHint(kind?: string) {
  if (kind === "tab") return "Screenshots stay limited to this tab.";
  if (kind === "window")
    return "Screenshots include the selected window. Use a dedicated meeting window.";
  return "Without a selection the camera sends the display under your pointer.";
}
function SourceButton({
  meeting,
  busy,
  list,
  disconnect,
}: {
  meeting: LiveMeetingState | null | undefined;
  busy: boolean;
  list: () => Promise<void>;
  disconnect: () => void;
}) {
  const label = meeting?.title ?? "Choose meeting window";
  const connected = !!meeting;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Button
        variant="outline"
        size="xs"
        className="min-w-0 flex-1 justify-start"
        title={label}
        disabled={busy}
        onClick={() => void list()}
      >
        <Monitor />
        <span className="truncate">{busy ? "Finding windows…" : label}</span>
      </Button>
      {connected ? (
        <Button
          size="icon-xs"
          variant="ghost"
          title="Disconnect source and return to display screenshots"
          aria-label="Disconnect source"
          onClick={disconnect}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}
