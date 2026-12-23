import type { LiveMeetingOptions, LiveSightProblem } from "@nestor/contracts";
import { useState } from "react";
import { useLiveValue } from "../state/live-store";

/** What this window's own buttons ran into. */
export interface OwnProblem {
  readonly text: string;
  readonly dismiss: () => void;
}

/** With a meeting on offer or none, "Reconnect" has nothing to go back to. */
export function wayOut(
  problem: LiveMeetingOptions["problem"],
): LiveSightProblem | undefined {
  return problem && problem.fix !== "allow-access"
    ? { ...problem, fix: "choose-source" }
    : problem;
}
const ofMeeting = ({ fix }: LiveSightProblem) => fix && fix !== "whole-tab";

/**
 * The notice for a failed button, shortcut or picture. It is always on screen
 * and the meeting line isn't, so while the notice stands it has the meeting's
 * reason and its button, and the line leaves out what is `told` here.
 */
export function useCallProblem(own?: OwnProblem) {
  const problem = useLiveValue((view) => view.problem);
  const blocked = useLiveValue((view) => view.meeting?.blocked);
  const refused = wayOut(useLiveValue((view) => view.meetingOptions?.problem));
  const [dismissed, dismiss] = useState(problem);
  const shown =
    problem && problem !== dismissed ? problem : { message: own?.text ?? "" };
  const now = [blocked, refused].filter((reason) => !!reason);
  const reason =
    now.find(({ message }) => message === shown.message) ??
    (ofMeeting(shown) ? now[0] : undefined);
  return {
    problem: reason
      ? { ...reason, message: "No picture was sent. " + reason.message }
      : shown,
    question: problem?.question ?? "",
    /** The meeting's reason that stands in it. */
    told: reason?.message,
    dismiss: () => {
      dismiss(problem);
      own?.dismiss();
    },
  };
}
export type CallNotice = ReturnType<typeof useCallProblem>;
