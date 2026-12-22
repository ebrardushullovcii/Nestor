import type { LiveMeetingApp, LiveSightProblem } from "@nestor/contracts";
import { sightProblem } from "@nestor/live-assistant";
import type { MeetingTarget } from "@nestor/os-integration";
import { asError, captureProblem, outOfSight } from "./meeting-problems";
import { windowImage } from "./screen-capture";
import type { MeetingParts } from "./meeting-recovery";
import type { MeetingSource } from "./meeting-source";
import { fingerprint, meetingCount, provider } from "./window-details";

const choose = (message: string) => asError({ message, fix: "choose-source" });
const NOT_FOUND = "No Meet, Teams or Zoom call is open. Join yours first.";
const OTHERS_ONLY =
  "That meeting isn’t open any more. Join it again, or choose another.";
const SEVERAL = "More than one meeting is open. Choose yours.";

const WINDOW_INSTEAD =
  "Couldn’t use the meeting tab, so Nestor looks at its window instead.";

const works = async (source: MeetingSource) =>
  (await source.check()) || outOfSight(source.blocked);

/** The first window that can be seen, or why none can. */
async function useWindow(
  source: MeetingSource,
  windows: readonly MeetingTarget[],
  live: () => boolean,
) {
  let problem: LiveSightProblem | undefined;
  for (const target of windows.slice(0, 3)) {
    if (!live()) return;
    source.useWindow(target);
    if (await works(source)) return;
    problem = source.blocked;
  }
  return problem;
}

/**
 * The same way out when the tab can't be used. Nobody chose the window, so it
 * has to be certain that it shows the same meeting, and a picture is tried
 * first. True when there is nothing left to do.
 */
export async function windowInstead(
  { browser, source, chooser }: MeetingParts,
  wanted: () => boolean,
) {
  const tab = browser.meeting;
  if (!tab?.meeting) return false;
  for (const target of await chooser.allowed()) {
    if (fingerprint(target) !== tab.meeting) continue;
    const seen = await windowImage(target).catch(() => null);
    if (!wanted()) return true;
    if (!seen) continue;
    source.useWindow(target, WINDOW_INSTEAD, source.lostTab ? tab : undefined);
    return true;
  }
  return false;
}

/** The windows of the one meeting that was asked for, or why there are none. */
function windowsOf(
  app: LiveMeetingApp | undefined,
  all: readonly MeetingTarget[],
) {
  const windows = app ? all.filter((target) => provider(target) === app) : all;
  if (meetingCount(windows) > 1) throw choose(SEVERAL);
  if (!windows.length) throw choose(all.length ? OTHERS_ONLY : NOT_FOUND);
  return windows;
}

interface Call {
  audio: boolean;
  live: () => boolean;
}
async function connect(parts: MeetingParts, { audio, live }: Call) {
  const { source, standby, chooser } = parts;
  const app = chooser.offered() ?? source.app;
  if (await standby.connect(audio, app ? { app } : {})) {
    if (live() && !(await works(source)))
      // Without one, the tab stays, says why and keeps trying.
      await windowInstead(parts, () => live() && !source.proven);
    return;
  }
  if (!live()) return;
  try {
    const windows = windowsOf(app, await chooser.meetings());
    const problem = await useWindow(source, windows, live);
    if (problem && live()) throw asError(problem);
  } catch (error) {
    if (live()) source.clear();
    throw captureProblem(error);
  }
}

/**
 * One button, then the first way that proves it works: the tab through the
 * paired browser, or the meeting's window. Returns what went wrong, if it did.
 */
export const connectMeeting = (parts: MeetingParts, call: Call) =>
  connect(parts, call).then(
    () => undefined,
    (error: unknown) => sightProblem(error),
  );
