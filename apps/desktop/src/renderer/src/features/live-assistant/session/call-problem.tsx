import type { LiveSightProblem } from "@nestor/contracts";
import { X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { SightFix } from "../meeting/sight-fix";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

const ofMeeting = ({ fix }: LiveSightProblem) => fix && fix !== "whole-tab";
/** The meeting bar below says why there is no picture, and has the way out. */
const toldBelow =
  (problem: LiveSightProblem) =>
  ({ meeting, meetingOptions }: LiveViewState) =>
    [meeting?.blocked, meetingOptions?.problem].some(
      (below) =>
        below && (ofMeeting(problem) || below.message === problem.message),
    );
const NO_PICTURE = { message: "No picture was sent." };

/** A failed button, shortcut or screenshot, with the way out when there is one. */
export function CallProblem(props: {
  /** What this window's own buttons ran into. */
  own?: { text: string; dismiss: () => void };
  className?: string;
  /** It stands above the meeting bar. */
  aboveMeeting?: boolean;
}) {
  const { own } = props;
  const problem = useLiveValue((view) => view.problem);
  const [dismissed, dismiss] = useState(problem);
  const shown =
    problem && problem !== dismissed ? problem : { message: own?.text ?? "" };
  const told = useLiveValue(toldBelow(shown)) && props.aboveMeeting;
  if (!shown.message) return null;
  return (
    <div
      role="alert"
      className={cn(
        "flex shrink-0 items-start gap-1 border-l-2 border-l-destructive pl-2 text-xs",
        props.className,
      )}
    >
      <div className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
        <SightFix
          problem={told ? NO_PICTURE : shown}
          wholeTab={() =>
            window.nestor.liveAssistant.screenshotWholeTab(
              problem?.question ?? "",
            )
          }
        />
      </div>
      <HintTip content="Dismiss">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={() => {
            dismiss(problem);
            own?.dismiss();
          }}
        >
          <X />
        </Button>
      </HintTip>
    </div>
  );
}
