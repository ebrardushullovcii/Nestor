import type { LiveMeetingApp } from "@nestor/contracts";
import type { MeetingTarget } from "@nestor/os-integration";
import type { BrowserLine } from "./browser-line";
import type { ConnectedTab } from "./call-link";
import type { MeetingSource } from "./meeting-source";
import type { Standing, Why } from "./meeting-words";
import { knownWindows, seenWindows } from "./open-windows";
import { fingerprint, inApp, provider } from "./window-details";

/** The meetings that are open now, in tabs and windows. Only looks, and asks for nothing. */
export class OpenMeetings {
  constructor(
    private readonly line: BrowserLine,
    private readonly source: Pick<MeetingSource, "over">,
  ) {}

  /** Not the one they left, whose window may still have its name. */
  going = (target: MeetingTarget) => {
    const { over } = this.source;
    return !over || fingerprint(target) !== over;
  };
  windows = async () => (await seenWindows()).filter(this.going);

  /** All of them in one text, to notice when that changes. */
  async all() {
    const windows = await this.windows();
    const ids = windows.map((target) => fingerprint(target) ?? target.id);
    return [...this.line.apps.map((app) => app + this.line.open(app)), ...ids]
      .sort()
      .join();
  }
  /** One to offer, and whether it is another than the one they had. */
  async offer(known: ConnectedTab | undefined): Promise<Standing["offered"]> {
    const [tab] = this.line.apps;
    const window = tab ? undefined : (await this.windows())[0];
    const app = tab ?? (window && provider(window));
    if (!app) return;
    const another = app === known?.app && isAnother(known, window);
    // Asked the same way as a press would, so it says at once what that needs.
    const asks = another || app !== known?.app;
    return {
      app,
      another,
      several: asks ? await this.several(app) : undefined,
    };
  }
  /**
   * No other meeting than this one is open. A window that doesn't say which it
   * shows counts as another. Undefined when Nestor can't look.
   */
  async only(meeting: string) {
    const windows = await knownWindows();
    if (this.line.open() > 1) return false;
    return windows?.every((target) => fingerprint(target) === meeting);
  }
  /** Why a press can't know which one they mean. */
  async several(app: LiveMeetingApp | undefined): Promise<Why | undefined> {
    if (this.line.open(app) > 1) return "several-tabs";
    const windows = await this.windows();
    const apps = new Set([...this.line.apps, ...windows.map(provider)]);
    const mixed = (!app && apps.size > 1) || this.beside(app, windows);
    return mixed || codes(app, windows).size > 1 ? "several" : undefined;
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
}

/**
 * The lost one comes back by itself, so a tab that is open now is another.
 * Only the windows of Google Meet say which meeting they show.
 */
function isAnother({ meeting }: ConnectedTab, window?: MeetingTarget) {
  if (!meeting || !window) return !!meeting;
  const code = fingerprint(window);
  return !!code && code !== meeting;
}

/** The meetings that windows of this app are certain to show. */
export const codes = (
  app: LiveMeetingApp | undefined,
  windows: readonly MeetingTarget[],
) =>
  new Set(
    windows
      .filter((target) => !app || provider(target) === app)
      .map(fingerprint)
      .filter((code) => code !== undefined),
  );
