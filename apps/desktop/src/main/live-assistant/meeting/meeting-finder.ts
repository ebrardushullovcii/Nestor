import type { LiveListedTab } from "@nestor/contracts";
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

/** The one timer that says when to look for the meeting again. */
class NextLook {
  /** Looked for the lost meeting this often. */
  tries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When that timer was set to go off, to bring it forward but never back. */
  private due = 0;
  constructor(private readonly look: () => void) {}
  get lastTry() {
    return this.tries >= BACK_MS.length - 1;
  }
  get gaveUp() {
    return this.tries >= BACK_MS.length;
  }
  plan(what: "lost" | "failing" | "nothing") {
    const wait = {
      lost: BACK_MS[this.tries] ?? LATER_MS,
      failing: RETRY_MS,
      nothing: LOOK_MS,
    }[what];
    const due = Date.now() + wait;
    if (this.due && this.due <= due) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(this.look, wait);
  }
  stop() {
    clearTimeout(this.timer);
    this.due = 0;
  }
}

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
 * By itself it connects only a meeting they said yes to: the one the call
 * already had, or the one of the call before while they are in it and no other
 * is open. Any other takes a press, and with several open the person chooses.
 */
export class MeetingFinder {
  readonly source: MeetingSource;
  private readonly line = new BrowserLine({
    came: (tab) => this.came(tab),
    letGo: () => this.source.loseTab(),
    dropped: () => this.active && !this.working && this.look(),
  });
  private readonly meetings: OpenMeetings;
  private readonly ways: MeetingWays;
  private active = false;
  private offers = false;
  private round = 0;
  private working = false;
  private readonly next = new NextLook(() => this.look());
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
    this.meetings = new OpenMeetings(this.line, this.source);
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
    if (!lost || why !== "tab-lost") return afterPress(why, pressed);
    const { ready, outdated } = line;
    const there = !gaveUp || !!line.open(known?.app);
    const needsClick = outdated && ready && there;
    return pressed ?? lostTab({ active, gaveUp, needsClick, ready });
  }
  /** Looked for in vain, or it can't be told from others, so another may be offered. */
  private get gaveUp() {
    return this.source.lost && (!this.returns || this.next.gaveUp);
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
    this.next.tries = 0;
    if (active) this.look();
  }
  private settle() {
    this.next.tries = 0;
    this.found = undefined;
  }
  forget() {
    this.stop();
    this.settle();
    this.line.close();
    this.ways.remember(this.source.known, this.dismissed);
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
    this.next.stop();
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
    const { returns, source, next } = this;
    next.plan(returns ? "lost" : source.failing ? "failing" : "nothing");
  }
  private look() {
    void this.work(async (current) => {
      const { source, ways } = this;
      await ways.look(current);
      const open = this.failed && (await this.meetings.all());
      if (current() && this.failed?.open !== open) this.failed = undefined;
      if (!current()) return;
      if (this.returns) await this.comeBack(current);
      else if (await ways.byItself(this.asks, current)) return;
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
    if (!known || (await this.ways.tab(known, current)) || !current()) return;
    if (this.next.lastTry && (await this.ways.sameWindow(known, current)))
      return;
    if (current()) this.next.tries++;
  }

  async connect() {
    if (!this.active) throw new Error("Resume your call first.");
    if (this.connecting) return;
    const { offered, ways } = this;
    const { known } = this.source;
    await this.pressed(
      (current) => ways.press(offered, current),
      () => this.allow(known, !!offered),
    );
  }
  tabs = () => this.line.tabs();
  /** One of those, for certain. */
  chooseTab = (tab: LiveListedTab) =>
    this.pressed(
      (current) => this.ways.listed(tab, current),
      () => this.events.chosen(),
    );
  private pressed(
    way: (current: Current) => Promise<Why | undefined>,
    connected: () => void,
  ) {
    return this.work(async (current) => {
      this.connecting = true;
      this.failed = undefined;
      this.events.changed();
      const why = await way(current);
      if (why) await this.fail(why, current);
      else if (current()) connected();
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
