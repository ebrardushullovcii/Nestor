import type { LiveListedTab, LiveMeetingApp } from "@nestor/contracts";
import type { MeetingTarget } from "@nestor/os-integration";
import type { BrowserLine, OpenTab } from "./browser-line";
import type { ConnectedTab } from "./call-link";
import type { MeetingSource } from "./meeting-source";
import {
  comesBack,
  dead,
  NoPicture,
  type Standing,
  type Why,
} from "./meeting-words";
import { codes, type OpenMeetings } from "./open-meetings";
import { allowedWindows, askedWindows } from "./open-windows";
import { windowImage } from "./screen-capture";
import { fingerprint, meetingCount, provider, sameTab } from "./window-details";

/** False once something newer started: a press, a choice, a click, a pause or the end. */
export type Current = () => boolean;

/**
 * The ways to connect a meeting: its tab, or its window. Each is one try that
 * remembers only which meeting they had said yes to. When to try is up to the
 * finder.
 */
export class MeetingWays {
  private before: ConnectedTab | undefined;
  /** The connection nobody pressed for in this call. */
  private unasked: number | undefined;
  constructor(
    private readonly line: BrowserLine,
    private readonly source: MeetingSource,
    private readonly meetings: OpenMeetings,
  ) {}

  /** The call is heard through its tab. */
  private get heard() {
    return this.source.audible && this.line.audio;
  }
  /** The window they chose. Its tab shows more, so that takes over if it can be seen. */
  chosen(target: MeetingTarget) {
    this.source.useWindow(target, { awaits: sameTab(target) });
  }
  /** The tab they chose from the list. Never the one before when it fails. */
  async listed({ id, app }: LiveListedTab, current: Current) {
    this.line.release();
    this.source.clear();
    const tab = await this.line.connect({ app, tab: id });
    if (!tab) return "tab-silent";
    if (!current()) return void this.line.refuse(tab);
    this.source.useTab(tab);
    return this.prove(current);
  }
  /** The tab of this meeting and no other. */
  async tab(wanted: ConnectedTab, current: Current, alone = false) {
    const tab = await this.ask(wanted, current, alone);
    if (!tab) return false;
    if (current()) this.source.useTab(tab);
    else this.line.refuse(tab);
    return true;
  }
  /** A call ended. Its meeting is asked about once, not in every call, unless they let go of it. */
  remember(known: ConnectedTab | undefined, letGo: boolean) {
    if (known || letGo)
      this.before = !letGo && known?.meeting ? known : undefined;
  }
  /** Without a press: the meeting they said yes to, or a better picture of it. True when that took over. */
  async byItself(may: boolean, current: Current) {
    const { source } = this;
    if (!source.title && may) await this.agreed(current);
    else if (await this.tabInstead(current)) return true;
    else if (source.failing) await source.check();
    return false;
  }
  /**
   * The meeting of the call before, only while no other can be meant: they are
   * in it now, and none else is open. A window can't tell the first, so it asks.
   */
  private async agreed(current: Current) {
    const { before, source } = this;
    if (!before?.meeting || !(await this.meetings.only(before.meeting))) return;
    if ((await this.tab(before, current, true)) && current())
      this.unasked = source.connection;
  }
  /** What is open now. What nobody pressed for is let go once another may be meant, so they are asked. */
  async look(current: Current) {
    const { source, line } = this;
    // Open for the whole call, so a click in the browser always works.
    await line.look();
    const { connection, known } = source;
    if (this.unasked !== connection || !known?.meeting) return;
    const other = (await this.meetings.only(known.meeting)) === false;
    if ((other || source.lost) && current()) source.clear();
  }
  /** The tab instead of the window that shows it now, once a picture of it has worked. */
  private async tabInstead(current: Current) {
    const { line, source } = this;
    const { wanted } = source;
    const tab = wanted && (await this.ask(wanted, current));
    if (!tab) return false;
    if (current() && (await source.works(tab)) && current()) {
      source.useTab(tab);
      return true;
    }
    line.refuse(tab);
    if (current()) source.declined = true;
    return false;
  }
  private async ask(
    { app, meeting }: ConnectedTab,
    current: Current,
    alone = false,
  ) {
    if (!current()) return;
    const lost = meeting ? { meeting } : {};
    const tab = await this.line.connect({ app, lost, alone });
    // An address can stop naming its meeting. It is still that one.
    return tab && { ...tab, ...lost };
  }
  /**
   * A window of this meeting. Nobody chose it, so it has to be certain that it
   * shows the same, and a picture is tried first. True when nothing is left to do.
   */
  async sameWindow({ app, meeting }: ConnectedTab, current: Current) {
    const { source } = this;
    const { going } = this.meetings;
    if (!meeting || !source.picturesEnabled) return false;
    for (const target of (await allowedWindows()).filter(going)) {
      if (!current() || !source.picturesEnabled) return false;
      if (fingerprint(target) !== meeting) continue;
      const problem = await tryPicture(target);
      if (!current() || source.seen) return true;
      if (problem) continue;
      this.replaceWithWindow(target, { app, meeting });
      return true;
    }
    return false;
  }

  private replaceWithWindow(target: MeetingTarget, known: ConnectedTab) {
    const { source } = this;
    const tab = !!source.title && source.kind === "tab";
    const gone = !source.title || (tab && source.lost);
    source.useWindow(target, {
      standIn: tab || source.standIn,
      awaits: gone ? known : source.awaits,
    });
  }
  /** One press: the meeting that is offered, else the one they had, else the only one open. Or why none. */
  async press(
    offered: Standing["offered"],
    current: Current,
  ): Promise<Why | undefined> {
    const { line, source } = this;
    const { known } = source;
    const other = offered && (offered.another || offered.app !== known?.app);
    await line.look();
    if (!known || other) return this.only(offered?.app, current);
    if (!source.lost) {
      if (!source.picturesEnabled || (await source.check())) return;
      if (this.stays) return this.instead(current);
    }
    // What is offered can't be told from the one they had, so it is meant.
    return this.same(known, !!offered, current);
  }
  /**
   * A tab is connected once more only when it gives no pictures any more. That
   * would end its sound, so with sound it takes the click itself. An old
   * extension can't do it at all.
   */
  private get stays() {
    const { source, line } = this;
    const again = dead(source.why) && !line.outdated && !this.heard;
    return source.kind === "tab" && !again;
  }
  /** The one they had: its tab, else its window, or the only one of its app. */
  private async same(known: ConnectedTab, offered: boolean, current: Current) {
    const { app, meeting } = known;
    // Nothing says which tab shows the same as a window without a code.
    const its = this.source.kind === "tab" || !!meeting;
    if (its && (await this.tab(known, current))) return this.prove(current);
    if (!current()) return;
    // Without a name, the only one of its app is the best guess.
    if (!meeting) return this.only(app, current);
    const why = await this.window(
      (target) => fingerprint(target) === meeting,
      current,
    );
    if (why && offered && current()) return this.only(app, current);
    return why === "none-open" && this.line.open() ? "not-open" : why;
  }
  private async only(app: LiveMeetingApp | undefined, current: Current) {
    const several = await this.meetings.several(app);
    if (several || !current()) return several;
    const tab = await this.line.connect(app ? { app } : {});
    if (tab) return this.onlyTab(tab, current);
    const why = await this.window(
      (target) => !app || provider(target) === app,
      current,
    );
    // Its tab is open but didn't answer.
    return why === "none-open" && this.line.open(app) ? "tab-silent" : why;
  }
  /** Only now it is known which meeting is in the tab. A window may show another. */
  private async onlyTab(tab: OpenTab, current: Current) {
    const others = codes(tab.app, await this.meetings.windows());
    if (tab.meeting) others.delete(tab.meeting);
    if (!current() || (tab.meeting && others.size)) {
      this.line.refuse(tab);
      return "several";
    }
    this.source.useTab(tab);
    return this.prove(current);
  }
  private async prove(current: Current) {
    if (!this.source.picturesEnabled) return;
    return (await this.source.check()) ? undefined : this.instead(current);
  }
  /** Without a window of the same meeting the tab stays, says why and is tried again. */
  private async instead(current: Current): Promise<Why | undefined> {
    if (!current()) return;
    const { source, line } = this;
    const { why, known } = source;
    // A window gives pictures, but the call would no longer be heard.
    if (this.heard)
      return why === "tab-no-frame" && !line.outdated ? "tab-heard" : undefined;
    if (known && !(why && comesBack(why)))
      await this.sameWindow(known, current);
  }
  /** The first of these windows that can be seen, or why none can. */
  private async window(
    wanted: (target: MeetingTarget) => boolean,
    current: Current,
  ): Promise<Why | undefined> {
    const all = await askedWindows().catch(reason);
    if (typeof all === "string") return all;
    const windows = all.filter(wanted).filter(this.meetings.going);
    if (!windows.length) return all.length ? "not-open" : "none-open";
    if (meetingCount(windows) > 1) return "several";
    let why: Why | undefined;
    for (const target of windows.slice(0, 3)) {
      if (!current()) return;
      why = this.source.picturesEnabled ? await tryPicture(target) : undefined;
      if (!current()) return;
      if (why && !comesBack(why)) continue;
      this.source.useWindow(target, { awaits: sameTab(target) });
      await this.source.check();
      return;
    }
    return why;
  }
}

/** Takes a picture that goes nowhere. Why it failed, if it did. */
const tryPicture = (target: MeetingTarget) =>
  windowImage(target).then(() => undefined, reason);
const reason = (error: unknown): Why => {
  if (error instanceof NoPicture) return error.why;
  console.error("[Meeting] Couldn’t connect the meeting.", error);
  return "unavailable";
};
