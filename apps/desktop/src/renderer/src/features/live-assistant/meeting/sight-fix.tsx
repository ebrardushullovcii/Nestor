import type { LiveScreenshotFix, LiveSightProblem } from "@nestor/contracts";
import { useState } from "react";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/button";
import { NOTICE_TEXT } from "../readiness/notice";
import { Problem, useAttempt } from "../shared/attempt";
import { WindowList } from "./window-list";

const LABEL: Record<LiveScreenshotFix, string> = {
  "allow-access": "Open privacy settings",
  reconnect: "Reconnect",
  "choose-source": "Choose meeting",
  "whole-tab": "Use the whole tab",
};

/** What the button does, and whether that failed. */
function useFix(
  fix: LiveSightProblem["fix"],
  way: {
    choose: () => void;
    wholeTab: (() => Promise<void>) | undefined;
    fixed: (() => void) | undefined;
  },
) {
  const [busy, setBusy] = useState(false);
  const { attempt, problem: failed } = useAttempt();
  const run = async (action: () => Promise<void>, then?: () => void) => {
    setBusy(true);
    if (await attempt(action)) then?.();
    setBusy(false);
  };
  const act = () => {
    if (fix === "choose-source") way.choose();
    else if (fix === "allow-access")
      void run(() => window.nestor.liveAssistant.openPrivacy("screen"));
    else if (fix === "reconnect")
      void run(
        () => window.nestor.liveAssistant.meetingTab("connect"),
        way.fixed,
      );
    else if (way.wholeTab) void run(way.wholeTab);
  };
  return { busy, failed, act };
}

/** Why there is no picture, and the one button that helps, right beside it. */
export function SightFix({
  problem,
  wholeTab,
  fixed,
  brief,
  choosing: told,
}: {
  problem: LiveSightProblem;
  /** Sends the whole tab once, where "Send only the shared screen" found no edges. */
  wholeTab?: () => Promise<void>;
  /** Tries the picture again after the meeting is back. */
  fixed?: () => void;
  /** Shares a line with other buttons in a tight popup; the reason is its tooltip. */
  brief?: boolean;
  /** The list of meetings opens or closes in its place. */
  choosing?: (open: boolean) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const choose = (open: boolean) => {
    setChoosing(open);
    told?.(open);
  };
  const { message, fix } = problem;
  const { busy, failed, act } = useFix(fix, {
    choose: () => choose(true),
    wholeTab,
    fixed,
  });
  if (choosing)
    return (
      <WindowList
        close={() => {
          choose(false);
          fixed?.();
        }}
      />
    );
  const offered = fix && (fix !== "whole-tab" || wholeTab);
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs",
        brief && "text-foreground-soft popup-tight:contents",
      )}
    >
      <p
        role="status"
        className={cn(
          // Its own line above the buttons, unless broken sound needs the room.
          brief
            ? "min-w-0 flex-1 basis-40 text-xs popup-tight:basis-full popup-unheard:sr-only"
            : NOTICE_TEXT,
        )}
      >
        {message}
      </p>
      {brief && !offered ? (
        <HintTip content={message}>
          <span className="hidden truncate popup-unheard:inline">
            No picture
          </span>
        </HintTip>
      ) : null}
      {failed === message ? null : <Problem text={failed} />}
      {offered ? (
        <HintTip content={brief ? message : null}>
          <Button
            type="button"
            // In a question it stands beside its Answer button.
            size={brief ? "sm" : "xs"}
            variant="soft"
            pending={busy}
            onClick={act}
          >
            {LABEL[fix]}
          </Button>
        </HintTip>
      ) : null}
    </div>
  );
}
