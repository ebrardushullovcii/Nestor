import type { LiveAssistantEvent, LiveSightProblem } from "@nestor/contracts";
import type { LiveViewState } from "./apply-live-event";

/** What didn’t work in the call. A failed picture has its question, to send again. */
export type CallProblem = LiveSightProblem & {
  question?: string;
  untilHeard?: boolean;
};

export function toProblem({
  message,
  question,
  fix,
  untilHeard,
}: Extract<LiveAssistantEvent, { type: "problem" }>): CallProblem | null {
  if (!message) return null;
  return {
    message,
    ...(question === undefined ? {} : { question }),
    ...(fix ? { fix } : {}),
    ...(untilHeard ? { untilHeard } : {}),
  };
}

const inSight = (meeting: LiveViewState["meeting"]) =>
  !!meeting && !meeting.blocked && !meeting.checking;

/** A failed picture is history once an answer followed or the meeting is back. */
export function problemAfter(
  { problem, meeting, turns }: LiveViewState,
  next: { meeting: LiveViewState["meeting"] } | { turnId: string },
) {
  if (problem?.question === undefined) return problem;
  const settled =
    "turnId" in next
      ? !turns.some(({ id }) => id === next.turnId)
      : inSight(next.meeting) && !inSight(meeting);
  return settled ? null : problem;
}
