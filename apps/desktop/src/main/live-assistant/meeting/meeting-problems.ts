import type { LiveSightProblem, LiveTabFailure } from "@nestor/contracts";
import { CaptureProblem } from "@nestor/live-assistant";
import {
  MeetingUnavailable,
  meetingImage,
  type MeetingProblem,
  type MeetingTarget,
} from "@nestor/os-integration";

/** The status, a card without a picture and a failed send all say the same. */
const problems: Record<MeetingProblem, LiveSightProblem> = {
  hidden: {
    message:
      "Can’t see the meeting while its window is minimized or on another desktop.",
  },
  changed: {
    message:
      "Another tab is in front of the meeting. Go back to it and Nestor sees it again.",
  },
  closed: { message: "The meeting window closed.", fix: "reconnect" },
  ambiguous: {
    message: "Several windows look like this meeting.",
    fix: "choose-source",
  },
  permission: {
    message:
      "Nestor isn’t allowed to see other windows. Allow Screen Recording for it in System Settings, under Privacy & Security.",
    fix: "reconnect",
  },
  access: {
    message: "Couldn’t read the meeting window.",
    fix: "reconnect",
  },
  unavailable: {
    message: "Couldn’t take a picture of the meeting window.",
    fix: "reconnect",
  },
};
export const TAB_LOST: LiveSightProblem = {
  message: "Lost the connection to the meeting tab.",
  fix: "reconnect",
};
export const TAB_BEHIND: LiveSightProblem = {
  message:
    "Another tab is in front of the meeting. Go back to it, or click the Nestor icon on the meeting tab once to see it from any tab.",
};

/** Seeing nothing is a problem. Not being able to read names or sharing isn't. */
export const sightLost = (problem: MeetingProblem | undefined) =>
  problem === "hidden" || problem === "changed" || problem === "closed"
    ? problems[problem]
    : undefined;

/** The meeting is known and only out of sight, so it comes back by itself. */
export const outOfSight = (problem: LiveSightProblem | undefined) =>
  !!problem && !problem.fix;

/** Pictures can work while macOS keeps the names in the window to itself. */
export const NAMES_NEED_ACCESS =
  "To show names, allow Accessibility for Nestor in System Settings, under Privacy & Security.";

const asError = ({ message, fix }: LiveSightProblem) =>
  new CaptureProblem(message, fix);
export const tabLost = () => asError(TAB_LOST);
export const captureProblem = (error: unknown) =>
  asError(
    problems[
      error instanceof MeetingUnavailable ? error.problem : "unavailable"
    ],
  );

/** A picture of the window, or why not in words. */
export function windowImage(helper: string, target: MeetingTarget) {
  return meetingImage(helper, target).catch((error: unknown) => {
    throw captureProblem(error);
  });
}

const tab: Record<LiveTabFailure, string> = {
  loading: "The shared screen is still loading in the meeting tab.",
  "no-presentation":
    "Couldn’t find the edges of the shared screen in the meeting tab.",
  moved: "The meeting layout kept changing during the screenshot.",
  "no-frame": "The meeting tab sent no picture.",
  "not-showing": TAB_BEHIND.message,
};

/**
 * "Send only the shared screen" is a privacy choice, so its failures offer the
 * whole tab and never send it unasked. An older Companion gives no reason and
 * can't make that exception.
 */
export function tabProblem(
  reason: LiveTabFailure | undefined,
  asked: { cropped: boolean; whole: boolean },
) {
  if (reason === "not-showing") return asError(TAB_BEHIND);
  if (asked.whole && !reason)
    return new CaptureProblem(
      "The meeting tab sent no picture. Reload Nestor Browser Companion on your browser’s Extensions page.",
      "reconnect",
    );
  const kind = reason ?? (asked.cropped ? "no-presentation" : "no-frame");
  return new CaptureProblem(
    tab[kind],
    asked.cropped && !asked.whole ? "whole-tab" : "reconnect",
  );
}
