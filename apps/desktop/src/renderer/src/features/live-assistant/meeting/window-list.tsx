import type { LiveMeetingWindow } from "@nestor/contracts";
import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { pressed } from "../shell/pressed";
import { useLiveValue } from "../state/live-store";
import { useDismiss } from "../shell/use-dismiss";
import { failureText } from "../shell/attempt";

const bridge = () => window.nestor.liveAssistant;

/** The app and whether it is the small floating copy of a meeting. */
const windowNote = ({
  app,
  title,
  meeting,
  floating,
  tab,
}: LiveMeetingWindow) =>
  [
    tab ? "Browser tab" : null,
    app === title ? null : app,
    meeting && floating ? "small floating window" : null,
  ]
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
      setError(failureText(reason, "Couldn’t list windows."));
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

/** A tab that works can see more than a window, so it isn't dropped by one click. */
function DropTab(props: { tab: string; yes: () => void; no: () => void }) {
  return (
    <div
      role="alertdialog"
      aria-label="Change the meeting?"
      className="grid gap-2 p-2"
    >
      <p className="text-xs text-foreground">
        Stop using the {props.tab} tab and use this one instead?
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="xs" autoFocus variant="secondary" onClick={props.no}>
          Keep the tab
        </Button>
        <Button size="xs" variant="ghost" onClick={pressed(props.yes)}>
          Use this one
        </Button>
      </div>
    </div>
  );
}

function Heading(props: { refresh: () => void; close: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-(--surface-panel-border) py-1 pr-1 pl-2">
      <span className="min-w-0 flex-1 truncate font-semibold">
        Choose the meeting
      </span>
      <Button type="button" variant="ghost" size="xs" onClick={props.refresh}>
        Refresh
      </Button>
      <HintTip content="Close">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Close the window list"
          onClick={props.close}
        >
          <X />
        </Button>
      </HintTip>
    </div>
  );
}

/** Every open window, meetings first. Behind "Choose another". */
export function WindowList({ close }: { close: () => void }) {
  const { windows, error, list, select } = useWindows(close);
  const box = useRef<HTMLDivElement>(null);
  const tab = useLiveValue(({ meeting }) =>
    meeting?.kind === "tab" && !meeting.blocked ? meeting.title : null,
  );
  const [picked, setPicked] = useState<LiveMeetingWindow>();
  const pick = (choice: LiveMeetingWindow) =>
    tab ? setPicked(choice) : select(choice);
  useDismiss(box, close, { outside: true });
  return (
    <div
      ref={box}
      role="group"
      data-popup-area="window-list"
      aria-label="Choose the meeting"
      // As wide as its place, never as wide as the longest title.
      className="flex max-h-[min(15rem,45dvh)] min-h-20 w-0 min-w-full shrink flex-col overflow-hidden rounded-(--radius-button) border border-(--surface-panel-border) bg-(--surface-panel) text-xs"
    >
      <Heading refresh={() => void list()} close={close} />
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
      {picked && tab ? (
        <DropTab
          tab={tab}
          yes={() => {
            setPicked(undefined);
            select(picked);
          }}
          no={() => setPicked(undefined)}
        />
      ) : windows?.length ? (
        <div
          data-scroll-gutter="none"
          // Gives way to the answers, a waiting question and the chat box.
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain scroll-edge-shadow [--scroll-edge-inset:0px]"
        >
          <Rows
            label="Meetings"
            windows={windows.filter((choice) => choice.meeting)}
            select={pick}
          />
          {windows.some((choice) => choice.tab) ? null : (
            <p className="px-2 py-1 text-muted-foreground">
              A browser window shows up with the tab in front. For another tab,
              bring it to the front first.
            </p>
          )}
          <Rows
            label="Other windows"
            windows={windows.filter((choice) => !choice.meeting)}
            select={pick}
          />
        </div>
      ) : null}
    </div>
  );
}
