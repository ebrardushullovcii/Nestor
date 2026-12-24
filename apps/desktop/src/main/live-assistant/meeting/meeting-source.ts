import type { LiveMeetingDetails, LiveTabSettings } from "@nestor/contracts";
import { watchMeeting, type MeetingTarget } from "@nestor/os-integration";
import type { OpenTab } from "./browser-line";
import type { ConnectedTab } from "./call-link";
import { meetingHelper } from "./meeting-helper";
import type { TabLabels } from "./meeting-observer";
import { MeetingShot } from "./meeting-shot";
import { meetingTab, tabWorks } from "./meeting-tab";
import { NoPicture, type Why } from "./meeting-words";
import { windowImage } from "./screen-capture";
import { friendlyName, provider, sameTab } from "./window-details";

/** One bad picture soon after a test needs no other test. */
const RECENT_MS = 5000;
/** Not being able to read names or sharing isn't a reason to see nothing. */
const outOfSight = ["hidden", "covered", "changed", "closed"];

interface SourceEvents {
  /** Another meeting, lost, or seen or not. */
  changed: () => void;
  read: (data: TabLabels & LiveMeetingDetails) => void;
  /** The history of a share needs small samples of each picture. */
  sampling: () => boolean;
}
interface WindowUse {
  /** The tab of the same meeting couldn't be used. */
  standIn?: boolean;
  /** That tab shows more, so it takes over once it can be connected. */
  awaits?: ConnectedTab | undefined;
}

/**
 * The connected meeting, a browser tab or a window: its pictures, and why there
 * are none. It never looks for a meeting and never tries again by itself.
 */
export class MeetingSource {
  private target: MeetingTarget | undefined;
  private tab: ReturnType<typeof meetingTab> | undefined;
  private unwatch: (() => void) | undefined;
  private options: LiveTabSettings | undefined;
  private listener: ((samples: Float32Array) => void) | undefined;
  private round = 0;
  private lastCheck = 0;
  private checking: Promise<boolean> | undefined;
  /** What the tab or window itself says, before anyone takes a picture. */
  private told: Why | undefined;
  private failed: Why | undefined;
  private worked = false;
  private readonly shot = new MeetingShot((whole) => this.image(whole));
  /** Which meeting it is. Stays known after it is lost. */
  known: ConnectedTab | undefined;
  standIn = false;
  awaits: ConnectedTab | undefined;
  /** That tab gave no picture. Tried again only when the window can't be seen. */
  declined = false;
  sharedOnly = false;
  /** Another number for every meeting that is connected or let go. */
  connection = 0;
  constructor(private readonly events: SourceEvents) {}

  get title() {
    const { known, target } = this;
    return known
      ? friendlyName(known.app)
      : target && (target.appName ?? target.title);
  }
  get kind(): "tab" | "window" {
    return this.target ? "window" : "tab";
  }
  get why() {
    return this.told ?? this.failed;
  }
  /** Not called connected until a picture has worked. */
  get seen() {
    return this.worked && !this.why;
  }
  /** Something else as soon as another meeting is connected, or this one is seen, or not for another reason. */
  get state() {
    return [this.connection, this.why, this.seen].join();
  }
  /** The tab to try instead of this window now. */
  get wanted() {
    return this.declined && this.seen ? undefined : this.awaits;
  }
  /** Its pictures fail and nothing says why it can't be seen. */
  get failing() {
    return !this.told && !!this.failed;
  }
  get lost() {
    return /^(tab-lost|tab-left|closed)$/.test(this.told ?? "");
  }
  /** The meeting they left, whose page may stay open under the same address. */
  get over() {
    return this.told === "tab-left" ? this.known?.meeting : undefined;
  }
  /** Connected by the click in the browser, which also allows its sound. */
  get audible() {
    return !!this.tab && !!this.known?.everywhere;
  }
  listenAudio = (receive: (samples: Float32Array) => void) => {
    this.listener = receive;
    return () => {
      if (this.listener === receive) this.listener = undefined;
    };
  };
  sampleFor = (bytes: Uint8Array) => this.tab?.sampleFor(bytes);

  useTab({ link, ...known }: OpenTab) {
    this.replace();
    this.known = known;
    this.tab = meetingTab(link, {
      audio: (samples) => this.listener?.(samples),
      read: this.events.read,
      showing: ({ showing, covered, sharedOnly }) => {
        this.sharedOnly = !!sharedOnly;
        this.tell(
          showing ? undefined : covered ? "tab-covered" : "tab-not-showing",
        );
      },
      disconnected: (left) => this.loseTab(left),
    });
    this.begin();
  }
  useWindow(target: MeetingTarget, { standIn = false, awaits }: WindowUse) {
    const app = provider(target);
    this.replace();
    this.target = target;
    this.known = sameTab(target) ?? (app && { app });
    this.standIn = standIn;
    this.awaits = awaits;
    this.begin();
  }
  works({ link }: OpenTab) {
    return !!this.options && tabWorks(link, this.options);
  }
  clear() {
    this.replace();
    this.events.changed();
  }
  /** The browser let go of it. */
  loseTab(left = false) {
    if (!this.tab) return;
    this.tab = undefined;
    this.sharedOnly = false;
    this.tell(left ? "tab-left" : "tab-lost");
  }
  private replace() {
    this.halt();
    this.tab?.close();
    this.tab = this.target = this.known = this.awaits = undefined;
    this.told = this.failed = undefined;
    this.worked = this.standIn = this.sharedOnly = this.declined = false;
    this.lastCheck = 0;
    this.connection++;
  }
  /** Pictures asked for before a change of share must not arrive after it. */
  reset() {
    this.round++;
    this.checking = undefined;
    this.shot.reset();
  }
  private halt() {
    this.reset();
    this.unwatch?.();
    this.unwatch = undefined;
  }
  /** Settings changed, or the call was paused or resumed. */
  configure(options: LiveTabSettings) {
    this.options = options;
    this.halt();
    this.begin();
  }
  private begin() {
    const { options, target } = this;
    this.events.changed();
    if (!options || !this.title || this.lost) return;
    this.tab?.configure(options);
    if (options.paused) return;
    if (target)
      this.unwatch = watchMeeting(
        meetingHelper(),
        target,
        (data) => {
          const { error = "" } = data;
          this.tell(outOfSight.includes(error) ? data.error : undefined);
          this.events.read(data);
        },
        options,
      );
    void this.check();
  }
  /** The window or tab says whether it can be seen, before anyone asks. */
  private tell(told: Why | undefined) {
    const back = !!this.told && !told;
    this.told = told;
    if (told) this.worked = false;
    // What a failed picture said is out of date once the meeting is back.
    if (back) this.failed = undefined;
    this.events.changed();
    if (back) void this.check();
  }
  /** Takes a picture that goes nowhere, to know rather than assume it works. */
  check(): Promise<boolean> {
    // Everyone who asks while one is being taken gets the same answer.
    if (this.checking) return this.checking;
    const task = this.test().finally(() => {
      if (this.checking === task) this.checking = undefined;
    });
    this.checking = task;
    return task;
  }
  private async test(): Promise<boolean> {
    const { round, connection } = this;
    this.lastCheck = Date.now();
    const failed = await this.shot
      .captureWhole()
      .then(() => undefined, this.whyOf);
    // Settings or the share changed meanwhile, so that picture says nothing any more.
    if (round !== this.round)
      return connection === this.connection && !this.options?.paused
        ? this.check()
        : false;
    return this.found(failed);
  }
  private found(failed: Why | undefined) {
    this.failed = failed;
    this.worked = !failed;
    this.events.changed();
    return this.seen;
  }
  private whyOf = (error: unknown): Why => {
    if (error instanceof NoPicture) return error.why;
    return this.target ? "unavailable" : "tab-no-frame";
  };
  async capture(whole = false) {
    const { round } = this;
    try {
      return await (whole ? this.shot.captureWhole() : this.shot.capture());
    } catch (error) {
      const slow = this.whyOf(error) === "slow" && round === this.round;
      // Nobody has to wait for a second one that hangs.
      if (slow) this.found("slow");
      // One bad picture is not a lost meeting. Look again before saying so.
      else if (Date.now() - this.lastCheck > RECENT_MS && !this.options?.paused)
        void this.check();
      throw error;
    }
  }
  private async image(whole: boolean) {
    if (this.target) return windowImage(this.target);
    // In the words of the status, so they never disagree.
    if (!this.tab) throw new NoPicture(this.told ?? "tab-lost");
    const sample = !whole && this.events.sampling();
    return this.tab.capture({ sample, whole });
  }
}
