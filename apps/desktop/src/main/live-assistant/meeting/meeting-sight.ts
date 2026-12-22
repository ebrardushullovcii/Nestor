import type { LiveSightProblem } from "@nestor/contracts";
import { sightProblem } from "@nestor/live-assistant";
import type { MeetingProblem } from "@nestor/os-integration";
import {
  sightLost,
  TAB_BEHIND,
  TAB_COVERED,
  TAB_LOST,
  TAB_MISSING,
  TAB_OFFLINE,
} from "./meeting-problems";

const tabs = {
  showing: undefined,
  behind: TAB_BEHIND,
  covered: TAB_COVERED,
  /** Being looked for. */
  gone: TAB_LOST,
  missing: TAB_MISSING,
  /** The browser or its extension is gone too. */
  offline: TAB_OFFLINE,
};
export type TabSight = keyof typeof tabs;

/**
 * Whether Nestor can see the meeting right now. One answer for the status, the
 * waiting questions, the chat box and every send, so they never disagree.
 */
export class MeetingSight {
  private works = false;
  private failure: LiveSightProblem | undefined;
  private lost: LiveSightProblem | undefined;
  /** Nothing to test: the window or tab says it can't be seen. */
  get gone() {
    return !!this.lost;
  }
  /** The tab went away, which Nestor tries to mend by itself. */
  get lostTab() {
    return this.lost === TAB_LOST || this.missing;
  }
  get missing() {
    return this.lost === TAB_MISSING || this.lost === TAB_OFFLINE;
  }
  get blocked() {
    return this.lost ?? this.failure;
  }
  /** Not called connected until a picture has worked. */
  get proven() {
    return this.works && !this.blocked;
  }
  worked() {
    this.works = true;
    this.failure = undefined;
  }
  failed(error: unknown) {
    this.works = false;
    this.failure = sightProblem(error);
  }
  window(problem: MeetingProblem | undefined) {
    this.notice(sightLost(problem));
  }
  tab(state: TabSight) {
    this.notice(tabs[state]);
  }
  private notice(lost: LiveSightProblem | undefined) {
    // What a failed picture said is out of date once the meeting is back.
    if (this.lost && !lost) this.failure = undefined;
    if (lost) this.works = false;
    this.lost = lost;
  }
}
