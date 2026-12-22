import { CaptureProblem, sightProblem } from "@nestor/live-assistant";
import type { MeetingTarget } from "@nestor/os-integration";
import { meetingHelper, type MeetingChoices } from "./meeting-choices";
import { captureProblem, outOfSight, windowImage } from "./meeting-problems";
import type { MeetingSource } from "./meeting-source";
import type { MeetingStandby } from "./meeting-standby";

const NOT_FOUND =
  "No Google Meet, Teams or Zoom meeting is open. Join it first, or choose its window.";

const WINDOW_INSTEAD =
  "Couldn’t use the meeting tab, so Nestor looks at its window instead.";

type Found = { source: MeetingSource; standby: MeetingStandby };

/** The first window that can be seen, or why none can. */
async function useWindow(
  source: MeetingSource,
  windows: readonly MeetingTarget[],
  { note, live }: { note: string | undefined; live: () => boolean },
) {
  let problem: string | undefined;
  for (const target of windows.slice(0, 3)) {
    if (!live()) return;
    source.useWindow(target, note);
    if (await works(source)) return;
    problem = source.blocked?.message;
  }
  return problem ?? NOT_FOUND;
}
const works = async (source: MeetingSource) =>
  (await source.check()) || outOfSight(source.blocked);

/**
 * The same way out when the tab went away during the call. A picture is tried
 * first, so a window that can't be seen never replaces a tab that may return.
 */
export async function windowInstead(
  source: MeetingSource,
  chooser: MeetingChoices,
) {
  for (const target of await chooser.allowed()) {
    const seen = await windowImage(meetingHelper(), target).catch(() => null);
    if (!source.lostTab) return true;
    if (!seen) continue;
    source.useWindow(target, WINDOW_INSTEAD);
    return true;
  }
  return false;
}

async function connect(
  { source, standby }: Found,
  chooser: MeetingChoices,
  { audio, live }: { audio: boolean; live: () => boolean },
) {
  const tab = await standby.connect(audio);
  if (!live() || (tab && (await works(source)))) return;
  const windows = await chooser.meetings().catch((error: unknown) => {
    source.clear();
    throw captureProblem(error);
  });
  const problem = await useWindow(source, windows, {
    live,
    note: tab ? WINDOW_INSTEAD : undefined,
  });
  if (!problem || !live()) return;
  source.clear();
  throw new CaptureProblem(problem);
}

/**
 * One button, then the first way that proves it works: the tab through the
 * paired browser, or the meeting's window. Returns what went wrong, if it did.
 */
export const connectMeeting = (...how: Parameters<typeof connect>) =>
  connect(...how).then(
    () => undefined,
    (error: unknown) => sightProblem(error).message,
  );
