import type { LiveMeetingWindow } from "@nestor/contracts";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";

const bridge = () => window.nestor.liveAssistant;

/** The app and whether it is the small floating copy of a meeting. */
const windowNote = ({ app, meeting, floating }: LiveMeetingWindow) =>
  [app, meeting && floating ? "small floating window" : null]
    .filter(Boolean)
    .join(" · ");

function Rows({
  label,
  windows,
  select,
}: {
  label: string;
  windows: readonly LiveMeetingWindow[];
  select: (choice: LiveMeetingWindow) => void;
}) {
  if (!windows.length) return null;
  return (
    <div role="group" aria-label={label} className="flex shrink-0 flex-col">
      <span className="px-2 pt-1.5 pb-0.5 font-medium text-muted-foreground">
        {label}
      </span>
      {windows.map((choice) => (
        <HintTip key={choice.token} content={choice.title}>
          <button
            type="button"
            className="flex min-h-9 shrink-0 flex-col justify-center px-2 py-1 text-left hover:bg-foreground/10 focus-ring"
            onClick={() => select(choice)}
          >
            <span className="w-full truncate text-foreground">
              {choice.title}
            </span>
            {windowNote(choice) ? (
              <span className="w-full truncate text-muted-foreground">
                {windowNote(choice)}
              </span>
            ) : null}
          </button>
        </HintTip>
      ))}
    </div>
  );
}

function useWindows(done: () => void) {
  const [windows, setWindows] = useState<readonly LiveMeetingWindow[]>();
  const [error, setError] = useState("");
  const list = useCallback(async () => {
    setError("");
    setWindows(undefined);
    try {
      const found = await bridge().listMeetingWindows();
      setWindows(found);
      if (!found.length) setError("No open windows found.");
    } catch (reason) {
      setWindows([]);
      setError(
        reason instanceof Error ? reason.message : "Couldn’t list windows.",
      );
    }
  }, []);
  useEffect(() => void list(), [list]);
  const select = (choice: LiveMeetingWindow) => {
    setError("");
    bridge()
      .selectMeetingWindow(choice.token)
      .then(done, () => {
        void list().then(() => setError("That window changed. Pick it again."));
      });
  };
  return { windows, error, list, select };
}

/** Every open window, meetings first. Behind "Choose another". */
export function WindowList({ close }: { close: () => void }) {
  const { windows, error, list, select } = useWindows(close);
  return (
    <div
      role="group"
      aria-label="Choose the meeting"
      className="flex min-w-0 shrink-0 flex-col rounded-(--radius-button) border border-(--surface-panel-border) bg-(--surface-panel) text-xs"
    >
      {windows ? null : (
        <p role="status" className="p-2 text-muted-foreground">
          Finding windows…
        </p>
      )}
      {error ? (
        <p role="alert" className="p-2 text-destructive">
          {error}
        </p>
      ) : null}
      {windows?.length ? (
        <div className="flex max-h-[min(13rem,38dvh)] flex-col overflow-y-auto overscroll-contain">
          <Rows
            label="Meetings"
            windows={windows.filter((choice) => choice.meeting)}
            select={select}
          />
          <Rows
            label="Other windows"
            windows={windows.filter((choice) => !choice.meeting)}
            select={select}
          />
        </div>
      ) : null}
      <div className="flex shrink-0 gap-1 border-t border-(--surface-panel-border) p-1">
        <Button type="button" variant="ghost" size="xs" onClick={close}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => void list()}
        >
          Refresh
        </Button>
      </div>
    </div>
  );
}
