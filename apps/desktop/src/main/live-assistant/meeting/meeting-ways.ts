import type { LiveMeetingApp } from "@nestor/contracts";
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
import { allowedWindows, askedWindows, seenWindows } from "./open-windows";
import { windowImage } from "./screen-capture";
import {
  fingerprint,
  inApp,
  maybeSame,
  meetingCount,
  provider,
  sameTab,
} from "./window-details";

/** False once something newer started: a press, a choice, a click, a pause or the end. */
export type Current = () => boolean;

/**
 * The ways to connect a meeting: its tab, or its window. Each is one try that
 * remembers nothing. When to try is up to the finder.
 */
export class MeetingWays {
  constructor(
    private readonly line: BrowserLine,
    private readonly source: MeetingSource,
  ) {}

  /** The call is heard through its tab. */
  private get heard() {
    return this.source.audible && this.line.audio;
  }
  /** What is open now, to notice when that changes. */
  async open() {
    const windows = await seenWindows();
    const ids = windows.map((target) => fingerprint(target) ?? target.id);
    return [...this.line.apps.map((app) => app + this.line.open(app)), ...ids]
      .sort()
      .join();
  }
  /** A meeting to offer, and whether it is another than the one they had. */
  async find(): Promise<Standing["offered"]> {
    const [tab] = this.line.apps;
    const window = tab ? undefined : (await seenWindows())[0];
    const app = tab ?? (window && provider(window));
    const { known } = this.source;
    // The lost one comes back by itself, so a tab that is open now is another.
    // Only the windows of Google Meet say which meeting they show.
    const code = window && fingerprint(window);
    const another =
      app === known?.app &&
      !!known?.meeting &&
      (!window || (!!code && code !== known.meeting));
    return app && { app, another };
  }
  /** The window they chose. Its tab shows more, unless they had that and want the window. */
  chosen(target: MeetingTarget) {
    const { source } = this;
    const { known } = source;
    const tab = sameTab(target);
    const had = source.kind === "tab" && !source.lost;
    const instead = had && known && tab && maybeSame(known, tab);
    source.useWindow(target, { awaits: instead ? undefined : tab });
  }
  /**
   * A tab and a call in the app itself. Nothing says whether they are the same,
   * and a tab stays open after they left its call.
   */
  private beside(app: LiveMeetingApp | undefined, windows: MeetingTarget[]) {
    return windows.some((target) => {
      const its = provider(target);
      const asked = (!app || its === app) && !!this.line.open(its);
      return asked && inApp(target);
    });
  }
  /** The tab of this meeting and no other. */
  async tab(wanted: ConnectedTab, current: Current) {
    const tab = await this.ask(wanted, current);
    if (!tab) return false;
    if (current()) this.source.useTab(tab);
    else this.line.refuse(tab);
    return true;
  }
  /** The tab instead of the window that shows it now, once a picture of it has worked. */
  async tabInstead(current: Current) {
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
  private async ask({ app, meeting }: ConnectedTab, current: Current) {
    if (!current()) return;
    const lost = meeting ? { meeting } : {};
    const tab = await this.line.connect({ app, lost });
    // An address can stop naming its meeting. It is still that one.
    return tab && { ...tab, ...lost };
  }
  /**
   * A window of this meeting. Nobody chose it, so it has to be certain that it
   * shows the same, and a picture is tried first. True when nothing is left to do.
   */
  async sameWindow({ app, meeting }: ConnectedTab, current: Current) {
    const { source } = this;
    if (!meeting) return false;
    for (const target of await allowedWindows()) {
      if (fingerprint(target) !== meeting) continue;
      const problem = await tryPicture(target);
      if (!current() || source.seen) return true;
      if (problem) continue;
      const tab = source.kind === "tab";
      source.useWindow(target, {
        standIn: tab || source.standIn,
        awaits: tab && source.lost ? { app, meeting } : source.awaits,
      });
      return true;
    }
    return false;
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
      if (await source.check()) return;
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
    const several = await this.several(app);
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
  private async several(app: LiveMeetingApp | undefined) {
    if (this.line.open(app) > 1) return "several-tabs";
    const windows = await seenWindows();
    const apps = new Set([...this.line.apps, ...windows.map(provider)]);
    const mixed = (!app && apps.size > 1) || this.beside(app, windows);
    return mixed || codes(app, windows).size > 1 ? "several" : undefined;
  }
  /** Only now it is known which meeting is in the tab. A window may show another. */
  private async onlyTab(tab: OpenTab, current: Current) {
    const others = codes(tab.app, await seenWindows());
    if (tab.meeting) others.delete(tab.meeting);
    if (!current() || (tab.meeting && others.size)) {
      this.line.refuse(tab);
      return "several";
    }
    this.source.useTab(tab);
    return this.prove(current);
  }
  private async prove(current: Current) {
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
    const windows = all.filter(wanted);
    if (!windows.length) return all.length ? "not-open" : "none-open";
    if (meetingCount(windows) > 1) return "several";
    let why: Why | undefined;
    for (const target of windows.slice(0, 3)) {
      if (!current()) return;
      why = await tryPicture(target);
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
/** The meetings that windows of this app are certain to show. */
const codes = (
  app: LiveMeetingApp | undefined,
  windows: readonly MeetingTarget[],
) =>
  new Set(
    windows
      .filter((target) => !app || provider(target) === app)
      .map(fingerprint)
      .filter((code) => code !== undefined),
  );
