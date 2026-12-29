import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { meetingStatus } from "./meeting-bar";
import { Problem, useAttempt } from "../shared/attempt";
import { pressed } from "../shared/pressed";
import { WindowList } from "./window-list";

const bridge = () => window.nestor.liveAssistant;

function choiceStatus(
  { meeting, meetingOptions: options }: LiveViewState,
  pictures: boolean,
) {
  if (options?.connecting) return "Connecting to the meeting…";
  if (meeting)
    return (
      meeting.blocked?.message ??
      (pictures || meeting.checking
        ? meetingStatus(meeting, pictures)
        : meeting.title)
    );
  return (
    options?.problem?.message ??
    (pictures
      ? "Choose the window for automatic screenshots."
      : "Optional for manual screenshots.")
  );
}

/** Which meeting this call uses, for the quick settings. */
export function MeetingChoice() {
  const meeting = useLiveValue((view) => view.meeting);
  const connecting = !!useLiveValue((view) => view.meetingOptions?.connecting);
  // Then the call shows that one, with a button of its own.
  const another = !!useLiveValue((view) => view.meetingOptions?.offer?.another);
  const paused = useLiveValue((view) => view.session?.status) !== "active";
  const status = useLiveValue((view) =>
    choiceStatus(view, !!view.settings.questions.screenQuestions),
  );
  // They looked for their meeting while a window that is none is connected.
  const none = useLiveValue(
    ({ meeting, meetingOptions }) =>
      meeting && !meeting.blocked && meetingOptions?.problem?.message,
  );
  const [choosing, choose] = useState(false);
  const { attempt, problem } = useAttempt();
  if (choosing) return <WindowList close={() => choose(false)} />;
  return (
    <div className="grid min-w-0 gap-2 [overflow-wrap:anywhere]">
      <p role="status" className="text-(length:--text-small) leading-5">
        {status}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant="soft"
          disabled={paused}
          onClick={() => choose(true)}
        >
          {meeting ? "Choose another" : "Choose a window"}
        </Button>
        {another || (meeting && !meeting.blocked?.fix) ? null : (
          <Button
            size="sm"
            variant="ghost"
            pending={connecting}
            disabled={paused}
            onClick={() => void attempt(() => bridge().meetingTab("connect"))}
          >
            {meeting ? "Reconnect" : "Find my meeting"}
          </Button>
        )}
        {meeting ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={pressed(
              () => void attempt(() => bridge().selectMeetingWindow(null)),
            )}
          >
            Stop using it
          </Button>
        ) : null}
      </div>
      <Problem text={problem || none || ""} />
      {paused ? (
        <p className="text-xs text-muted-foreground">
          Resume the call to change the meeting.
        </p>
      ) : null}
    </div>
  );
}
