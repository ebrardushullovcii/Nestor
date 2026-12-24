import type {
  LiveAssistantEvent,
  LiveAssistantStatus,
  LiveCurrentQuestion,
  LiveSightProblem,
} from "@nestor/contracts";
import { isKeyFailure } from "@nestor/live-assistant";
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

/** Nothing was heard to answer, until they say something. */
export const asking = (
  state: LiveViewState,
  question: LiveCurrentQuestion | null,
): LiveViewState => ({
  ...state,
  currentQuestion: question,
  problem: question && state.problem?.untilHeard ? null : state.problem,
});

/** What failed for want of a key is over once another key or company answers. */
export function withStatus(
  state: LiveViewState,
  status: LiveAssistantStatus,
): LiveViewState {
  const other = status.aiChangedAt !== state.status.aiChangedAt;
  const over = other && isKeyFailure(state.problem?.message);
  return { ...state, status, problem: over ? null : state.problem };
}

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
