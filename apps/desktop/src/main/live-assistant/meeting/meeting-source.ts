import type { LiveTabSettings } from "@nestor/contracts";
import {
  watchMeeting,
  type MeetingLabels,
  type MeetingTarget,
} from "@nestor/os-integration";
import type { ConnectedTab, MeetingLink } from "./call-link";
import type { MeetingBrowser } from "./meeting-browser";
import { meetingHelper } from "./meeting-helper";
import { asError, TAB_LOST } from "./meeting-problems";
import { windowImage } from "./screen-capture";
import { MeetingShot } from "./meeting-shot";
import { MeetingSight } from "./meeting-sight";
import { friendlyName, provider } from "./window-details";

/** A meeting that couldn't be seen is tried again this often. */
const RETRY_MS = 5000;

/** The connected meeting, a browser tab or a window, and whether it can be seen. */
export class MeetingSource {
  private target: MeetingTarget | undefined;
  private stop: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private options: LiveTabSettings | undefined;
  private round = 0;
  private lastCheck = 0;
  private checking: Promise<boolean> | undefined;
  private sight = new MeetingSight();
  note: string | undefined;
  /** The lost tab that this window stands in for until the tab is back. */
  insteadOf: ConnectedTab | undefined;
  private readonly shot = new MeetingShot((whole) => this.image(whole));
  constructor(
    private readonly browser: MeetingBrowser,
    private readonly events: {
      read: (data: MeetingLabels) => void;
      /** The history of a share needs small samples of each picture. */
      sampling: () => boolean;
      /** Chosen, lost, or in sight again. */
      changed: () => void;
    },
  ) {}
  get title() {
    const { target } = this;
    if (!target) return this.browser.title;
    const app = provider(target);
    return app ? friendlyName(app) : (target.appName ?? target.title);
  }
  get app() {
    return this.target ? provider(this.target) : this.browser.meeting?.app;
  }
  get kind(): "tab" | "window" {
    return this.target ? "window" : "tab";
  }
  get blocked() {
    return this.title ? this.sight.blocked : undefined;
  }
  get lostTab() {
    return !this.target && !!this.title && this.sight.lostTab;
  }
  /** Looked for in vain, so another meeting may be offered. */
  get missing() {
    return this.lostTab && this.sight.missing;
  }
  get proven() {
    return this.sight.proven;
  }
  useTab(link: MeetingLink, tab: ConnectedTab) {
    this.replace();
    this.browser.connect(link, tab);
    this.events.changed();
    this.begin();
  }
  useWindow(target: MeetingTarget, note?: string, insteadOf?: ConnectedTab) {
    this.replace();
    this.browser.clear();
    this.target = target;
    this.note = note;
    this.insteadOf = insteadOf;
    this.events.changed();
    this.begin();
  }
  clear() {
    this.replace();
    this.browser.clear();
    this.events.changed();
  }
  private replace() {
    this.halt();
    this.target = undefined;
    this.note = undefined;
    this.insteadOf = undefined;
    this.sight = new MeetingSight();
    this.lastCheck = 0;
  }
  private halt() {
    this.round++;
    clearTimeout(this.timer);
    this.checking = undefined;
    this.shot.reset();
    this.stop?.();
    this.stop = undefined;
  }
  /** Settings changed, or the call was paused or resumed. */
  configure(options: LiveTabSettings) {
    this.options = options;
    this.halt();
    this.begin();
  }
  private begin() {
    const { options, target } = this;
    if (!options || !this.title) return;
    this.browser.configure(options);
    if (options.paused) return;
    if (target)
      this.stop = watchMeeting(
        meetingHelper(),
        target,
        (data) => {
          this.look((sight) => sight.window(data.error));
          this.events.read(data);
        },
        options,
      );
    void this.check();
  }
  /** The window or tab says whether it can be seen, before anyone asks. */
  look(notice: (sight: MeetingSight) => void) {
    const before = this.sight.blocked?.message;
    notice(this.sight);
    const now = this.sight.blocked?.message;
    if (before === now) return;
    this.events.changed();
    if (!now) void this.check();
  }
  /** Takes a picture that goes nowhere, to know rather than assume it works. */
  check(): Promise<boolean> {
    if (!this.title) return Promise.resolve(false);
    // Everyone who asks while one is being taken gets the same answer.
    if (this.checking) return this.checking;
    const task = this.test().finally(() => {
      if (this.checking === task) this.checking = undefined;
    });
    this.checking = task;
    return task;
  }
  private async test(): Promise<boolean> {
    clearTimeout(this.timer);
    const { round } = this;
    const before = this.sight.proven;
    this.lastCheck = Date.now();
    let failure: { error: unknown } | undefined;
    try {
      await this.shot.captureWhole();
    } catch (error) {
      failure = { error };
    }
    if (round !== this.round) return false;
    if (failure) this.sight.failed(failure.error);
    else this.sight.worked();
    if (!before || failure) this.events.changed();
    // Telling the others may have ended this round.
    if (failure && round === this.round) this.retry();
    return this.sight.proven;
  }
  private retry() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.sight.gone) this.retry();
      else void this.check();
    }, RETRY_MS);
  }
  async capture(whole = false) {
    try {
      return await (whole ? this.shot.captureWhole() : this.shot.capture());
    } catch (error) {
      // One bad picture is not a lost meeting. Look again before saying so.
      if (Date.now() - this.lastCheck > RETRY_MS && !this.options?.paused)
        void this.check();
      throw error;
    }
  }
  /** Pictures asked for before a change of share must not arrive after it. */
  reset() {
    this.shot.reset();
  }
  private async image(whole: boolean) {
    if (this.target) return windowImage(this.target);
    const picture = this.browser.capture({
      sample: !whole && this.events.sampling(),
      whole,
    });
    // In the words of the status, so they never disagree.
    if (!picture) throw asError(this.sight.blocked ?? TAB_LOST);
    return picture;
  }
}
