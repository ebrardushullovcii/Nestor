import { windowInstead } from "./connect-meeting";
import type { MeetingBrowser } from "./meeting-browser";
import type { MeetingChoices } from "./meeting-choices";
import type { MeetingSource } from "./meeting-source";
import type { MeetingStandby } from "./meeting-standby";

/** A reload takes a moment, a browser update or restart up to half a minute. */
const WAITS_MS = [600, 1000, 1500, 2000, 3000];
const LATER_MS = 6000;

/** What finds, connects and reads the meeting of a call. */
export interface MeetingParts {
  browser: MeetingBrowser;
  chooser: MeetingChoices;
  source: MeetingSource;
  standby: MeetingStandby;
}

/**
 * Brings back a meeting tab that went away by itself: reloaded, reopened, or
 * its browser or connection restarted. After a few tries the meeting's window
 * is used instead, if there is one and Nestor may already look at windows.
 */
export class MeetingRecovery {
  private round = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private readonly parts: MeetingParts,
    /** The call runs. */
    private readonly active: () => boolean,
  ) {}
  stop() {
    this.round++;
    clearTimeout(this.timer);
  }
  start() {
    this.stop();
    this.next(0, this.round);
  }
  private next(tries: number, round: number) {
    this.timer = setTimeout(
      () => void this.attempt(tries, round),
      WAITS_MS[tries] ?? LATER_MS,
    );
  }
  private async attempt(tries: number, round: number) {
    const { browser, chooser, source, standby } = this.parts;
    const wanted = () => round === this.round && source.lostTab;
    if (!wanted()) return;
    // Not while the person is connecting a meeting by hand.
    if (this.active() && !chooser.busy()) {
      if (await standby.connect(browser.audio)) return;
      if (tries >= WAITS_MS.length - 1) {
        if (!wanted()) return;
        if (await windowInstead(source, chooser)) return;
        if (!wanted()) return;
        source.look((sight) => sight.tab("missing"));
      }
    }
    if (wanted()) this.next(tries + 1, round);
  }
}
