import type { MeetingTarget } from "@nestor/os-integration";
import { BrowserLine, type OpenTab } from "./browser-line";
import type { ConnectedTab } from "./call-link";
import { MeetingSource } from "./meeting-source";
import { MeetingWays, type Current } from "./meeting-ways";
import { afterPress, lostTab, type Standing, type Why } from "./meeting-words";
import { OpenMeetings } from "./open-meetings";
import { maybeSame } from "./window-details";

/** People often join after pressing Start, so keep looking during the call. */
const LOOK_MS = 8000;
/** A meeting that couldn't be seen is tried again this often. */
const RETRY_MS = 5000;
/** A reload takes a moment, a browser update or restart up to half a minute. */
const BACK_MS = [600, 1000, 1500, 2000, 3000];
const LATER_MS = 6000;

type SourceEvents = ConstructorParameters<typeof MeetingSource>[0];
interface FinderEvents extends SourceEvents {
  /** The person connected a meeting. Never sent for what Nestor does by itself. */
  chosen: () => void;
}

/**
 * Finds the meeting of a call, connects it and gets back to it. The only place
 * that decides: it does one thing at a time, and one timer says when it looks
 * again. The browser, the windows and the source only report, and the ways to
 * connect a meeting are tried when this says so.
 *
 * By itself it connects only the meeting the call already had. Any other takes
 * a press, and with several open the person chooses.
 */
export class MeetingFinder {
  readonly source: MeetingSource;
  private readonly line = new BrowserLine({
    came: (tab) => this.came(tab),
    letGo: () => this.source.loseTab(),
    dropped: () => this.active && !this.working && this.look(),
  });
  private readonly meetings = new OpenMeetings(this.line);
  private readonly ways: MeetingWays;
  private active = false;
  private offers = false;
  private round = 0;
  private working = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When that timer was set to go off, to bring it forward but never back. */
  private due = 0;
  /** Looked for the lost meeting this often. */
  private tries = 0;
  private connecting = false;
  private found: Standing["offered"];
  /** "Not now" and "Stop using it" count for the whole call. */
  private dismissed = false;
  /** Why they have to do something. Forgotten when what is open or connected changes, or why it can't be seen. */
  private failed: { why: Why; open: string; state: string } | undefined;
  constructor(private readonly events: FinderEvents) {
    this.source = new MeetingSource({
      ...events,
      changed: () => {
        if (this.failed?.state !== this.source.state) this.failed = undefined;
        // It is there, so the next time it goes everything starts afresh.
        if (this.source.title && !this.source.lost) this.settle();
        this.plan();
        events.changed();
      },
    });
    this.ways = new MeetingWays(this.line, this.source, this.meetings);
  }

  /** Every fact behind what the person reads. */
  standing(): Standing {
    const { line, source, offered, connecting, why } = this;
    const { title, kind, seen, standIn, sharedOnly } = source;
    const deaf = this.active && line.audio && !source.audible && line.mute;
    return {
      ...{ title, kind, seen, standIn, sharedOnly, offered, connecting },
      why,
      outdated: line.outdated && kind === "tab",
      namesRefused: false,
      problem: this.failed?.why,
      deaf: deaf || undefined,
    };
  }
  /** The one reason there is no picture of the connected meeting now. */
  get why(): Why | undefined {
    const { active, line, gaveUp, offered, failed } = this;
    const { why, lost, known } = this.source;
    const pressed = active && !offered ? failed?.why : undefined;
    if (!lost || why === "closed") return afterPress(why, pressed);
    const { ready, outdated } = line;
    const there = !gaveUp || !!line.open(known?.app);
    const needsClick = outdated && ready && there;
    return pressed ?? lostTab({ active, gaveUp, needsClick, ready });
  }
  /** Looked for in vain, or it can't be told from others, so another may be offered. */
  private get gaveUp() {
    return this.source.lost && (!this.returns || this.tries >= BACK_MS.length);
  }
  /** A lost tab can be found again, and a window only by its meeting code. */
  private get returns() {
    const { lost, kind, known } = this.source;
    return lost && (kind === "tab" || !!known?.meeting);
  }
  /** Nothing is connected, and they may be asked about what is open. */
  private get asks() {
    const free = !this.source.title || this.gaveUp;
    return free && this.offers && !this.dismissed;
  }
  private get offered() {
    return this.asks ? this.found : undefined;
  }

  /** The call started, went on, paused or ended. */
  run(active: boolean) {
    this.stop();
    this.active = active;
    this.tries = 0;
    if (active) this.look();
  }
  private settle() {
    this.tries = 0;
    this.found = undefined;
  }
  forget() {
    this.stop();
    this.settle();
    this.line.close();
    this.dismissed = false;
    this.source.clear();
  }
  configure({ offers, audio }: { offers: boolean; audio: boolean }) {
    this.offers = offers;
    if (audio === this.line.audio) return;
    const pressed = this.connecting;
    this.stop();
    this.line.hear(audio);
    this.source.loseTab();
    if (pressed) void this.connect();
    else if (this.active) this.look();
  }
  private stop() {
    clearTimeout(this.timer);
    this.due = 0;
    this.working = this.connecting = false;
    this.line.cancel();
    return ++this.round;
  }
  private async work(task: (current: Current) => Promise<unknown>) {
    const round = this.stop();
    const current = () => round === this.round;
    this.working = true;
    try {
      await task(current);
    } catch (error) {
      console.error("[Meeting] Couldn’t look for the meeting.", error);
    }
    if (!current()) return;
    this.working = this.connecting = false;
    this.plan();
    this.events.changed();
  }
  private plan() {
    if (!this.active || this.working) return;
    const { source, tries } = this;
    const wait = this.returns
      ? (BACK_MS[tries] ?? LATER_MS)
      : source.failing
        ? RETRY_MS
        : LOOK_MS;
    const due = Date.now() + wait;
    if (this.due && this.due <= due) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => this.look(), wait);
  }
  private look() {
    void this.work(async (current) => {
      const { line, source, ways } = this;
      // Open for the whole call, so a click in the browser always works.
      await line.look();
      const { failed } = this;
      if (failed && (await this.meetings.all()) !== failed.open && current())
        this.failed = undefined;
      if (!current()) return;
      if (this.returns) await this.comeBack(current);
      else if (await ways.tabInstead(current)) return;
      else if (source.failing) await source.check();
      if (!current() || !this.asks) return;
      const found = await this.meetings.offer(source.known);
      if (current()) this.found = found;
    });
  }
  /**
   * The same meeting again: its tab, and after a few tries a window that is
   * certainly the same, if Nestor may already look at windows.
   */
  private async comeBack(current: Current) {
    const { known } = this.source;
    if (!known) return;
    const last = this.tries >= BACK_MS.length - 1;
    if ((await this.ways.tab(known, current)) || !current()) return;
    if (last && (await this.ways.sameWindow(known, current))) return;
    if (current()) this.tries++;
  }

  async connect() {
    if (!this.active) throw new Error("Resume your call first.");
    if (this.connecting) return;
    await this.work(async (current) => {
      this.connecting = true;
      this.failed = undefined;
      this.events.changed();
      const { offered, ways, source } = this;
      const { known } = source;
      const why = await ways.press(offered, current);
      if (why) await this.fail(why, current);
      else if (current()) this.allow(known, !!offered);
    });
  }
  private async fail(why: Why, current: Current) {
    const open = await this.meetings.all();
    if (current()) this.failed = { why, open, state: this.source.state };
  }
  /** Pictures stay as they set them for a meeting they had already connected. */
  private allow(before: ConnectedTab | undefined, offered = false) {
    const { known } = this.source;
    if (offered || !before || !known || !maybeSame(before, known))
      this.events.chosen();
  }
  choose(target: MeetingTarget) {
    this.line.release();
    this.use(() => this.ways.chosen(target));
    this.events.chosen();
  }
  /** "Not now", or they let go of it. */
  dismiss(letGo: boolean) {
    this.dismissed = true;
    this.failed = undefined;
    if (!letGo) return this.events.changed();
    this.line.release();
    this.use(() => this.source.clear());
  }
  /** A click in the browser, or the lost tab after nobody waited any more. */
  private came(tab: OpenTab) {
    const { known, lost } = this.source;
    const back = this.active && lost && known?.meeting;
    if (!tab.everywhere && (!back || tab.meeting !== back))
      return this.line.refuse(tab);
    this.use(() => this.source.useTab(tab));
    if (tab.everywhere) this.allow(known);
  }
  /** Whatever else was going on, this is the meeting now. */
  private use(connect: () => void) {
    this.stop();
    connect();
    if (this.active) this.look();
  }
}
