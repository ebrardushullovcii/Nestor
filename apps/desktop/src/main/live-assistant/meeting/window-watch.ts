import type { LiveTabSettings } from "@nestor/contracts";
import {
  watchMeeting,
  type MeetingLabels,
  type MeetingTarget,
} from "@nestor/os-integration";
import { meetingHelper } from "./meeting-helper";
import type { TabLabels } from "./meeting-observer";
import type { Why } from "./meeting-words";
import { sharedBeside } from "./screen-capture";

/** Not being able to read names or sharing isn't a reason to see nothing. */
const outOfSight = ["hidden", "covered", "changed", "closed"];

interface WindowLook {
  /** Why it can't be seen. */
  why: Why | undefined;
  /** Out of sight, but the shared screen has a window of its own that isn't. */
  sharedOnly: boolean;
  data: TabLabels;
}

/** Keeps looking at the meeting's window until it is stopped. */
export function watchWindow(
  target: MeetingTarget,
  options: LiveTabSettings,
  receive: (look: WindowLook) => void,
) {
  let stopped = false;
  const look = async (data: MeetingLabels) => {
    const why = outOfSight.includes(data.error ?? "") ? data.error : undefined;
    const shared = why === "hidden" && !!(await sharedBeside(target));
    if (stopped) return;
    if (shared) receive({ why: undefined, sharedOnly: true, data: { shared } });
    else receive({ why, sharedOnly: false, data });
  };
  const stop = watchMeeting(
    meetingHelper(),
    target,
    (data) => void look(data),
    options,
  );
  return () => {
    stopped = true;
    stop();
  };
}
