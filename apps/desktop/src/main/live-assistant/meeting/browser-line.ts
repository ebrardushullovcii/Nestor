import {
  LiveTabCountsSchema,
  LiveTabListSchema,
  type LiveListedTab,
  type LiveMeetingApp,
  type LiveTabCounts,
} from "@nestor/contracts";
import { loadCompanionRelay } from "../../services/browser/companion/load-companion-relay";
import {
  callLink,
  type ConnectedTab,
  type MeetingLink,
  type WantedTab,
} from "./call-link";

export interface OpenTab extends ConnectedTab {
  link: MeetingLink;
}
type Relay = Awaited<ReturnType<typeof loadCompanionRelay>>;

/** Longer than the browser needs to open a tab for pictures. */
const CONNECT_MS = 6000;

/** Without a name it is the tab the lost meeting was in. The browser knows. */
const fits = (tab: OpenTab, { app, lost }: WantedTab) =>
  (!app || tab.app === app) &&
  (!lost?.meeting || !tab.meeting || tab.meeting === lost.meeting);

/**
 * The call's line to the paired browser: which meetings are open in it, and
 * the tab that was asked for. It decides nothing and has no timer of its own.
 */
export class BrowserLine {
  private link: ReturnType<typeof callLink> | undefined;
  /** The browser it leads to. */
  private browser: string | null = null;
  /** Why there is no line, once that is known. */
  private missing: "setup" | "closed" | undefined;
  private looking: Promise<void> | undefined;
  /** Changes when the line closes, so what was still opening it stops. */
  private visit = {};
  private waiting: ((tab?: OpenTab) => void) | undefined;
  private counts: LiveTabCounts = {};
  /** Call audio comes from the meeting tab. */
  audio = false;
  /** The browser still runs an extension from before this Nestor. */
  outdated = false;
  constructor(
    private readonly events: {
      /** A tab nobody waits for: a click in the browser, or a late answer. */
      came: (tab: OpenTab) => void;
      /** The tab connected before, if any, is no longer. */
      letGo: () => void;
      /** It has to be opened again. */
      dropped: () => void;
    },
  ) {}
  get ready() {
    return !!this.link;
  }
  /** What the sound of a tab still needs, before a click connected it. */
  get mute() {
    return this.link ? "click" : this.missing;
  }
  get apps() {
    return Object.keys(this.counts) as LiveMeetingApp[];
  }
  /** How many meetings are open, of one app or of all. */
  open(app?: LiveMeetingApp) {
    const apps = app ? [app] : this.apps;
    return apps.reduce((sum, name) => sum + (this.counts[name] ?? 0), 0);
  }
  /** Opens the line when a browser is paired and online, and counts its meetings. */
  look() {
    const { visit } = this;
    this.looking ??= this.refresh(() => visit === this.visit).finally(() => {
      if (visit === this.visit) this.looking = undefined;
    });
    return this.looking;
  }
  private async refresh(here: () => boolean) {
    let counts: LiveTabCounts = {};
    let missing: typeof this.missing;
    try {
      const relay = await loadCompanionRelay();
      const { pinnedBrowserId: id, connected } = relay.getPinnedState();
      if (!here()) return;
      if (id !== this.browser) this.leave();
      this.browser = id;
      missing = id && !connected ? "closed" : "setup";
      if (id && connected) {
        this.outdated = !!relay
          .status()
          .pairedBrowsers.find((browser) => browser.id === id)?.updateRequired;
        if (!this.link) await this.connectLine(relay);
        if (!here()) return;
        const command = { type: "discover" };
        const found = await relay.rpc(id, "meeting.control", { command }, 1000);
        counts = LiveTabCountsSchema.parse(found.counts);
      }
    } catch {
      // Offline, or an older Companion. The meeting window still works.
    }
    if (here()) Object.assign(this, { counts, missing });
  }
  /** Every meeting tab by its title. None without the extension, or with an older one. */
  async tabs(): Promise<readonly LiveListedTab[]> {
    const { browser: id } = this;
    if (!id || !this.link || !this.open()) return [];
    try {
      const relay = await loadCompanionRelay();
      const command = { type: "list" };
      const found = await relay.rpc(id, "meeting.control", { command }, 1000);
      return LiveTabListSchema.parse(found.tabs);
    } catch {
      return [];
    }
  }
  /** Another browser was paired, so the tab of this one is gone. */
  private leave() {
    if (!this.link) return;
    this.link.close();
    this.link = undefined;
    this.events.letGo();
  }
  private async connectLine(relay: Relay) {
    const link = callLink(relay, this.audio, {
      // Extension 0.3.0 doesn't say it, and connects by a click only.
      connected: (line, { everywhere = true, ...tab }) =>
        this.arrived({ ...tab, everywhere, link: line }),
      closed: () => {
        this.cancel();
        // That one also gives up the line, after two minutes without a click.
        if (this.outdated) this.drop();
      },
      ended: () => {
        if (this.link === link) this.link = undefined;
        this.missing = undefined;
        this.cancel();
      },
    });
    this.link = link;
    await link.ready.catch((error: unknown) => {
      link.close();
      if (this.link === link) this.link = undefined;
      throw error;
    });
  }
  private arrived(tab: OpenTab) {
    const { waiting } = this;
    // A click is always the person's own choice, whatever was asked for.
    if (tab.everywhere || !waiting) return this.events.came(tab);
    this.waiting = undefined;
    waiting(tab);
  }
  /** Asks for a meeting tab. Nothing when that one can't be connected. */
  async connect(wanted: WantedTab) {
    const { link } = this;
    // An old one would take any meeting for the one that was lost.
    if (!link || !this.open(wanted.app) || (wanted.lost && this.outdated))
      return;
    this.cancel();
    const tab = await new Promise<OpenTab | undefined>((resolve) => {
      const timer = setTimeout(() => this.cancel(), CONNECT_MS);
      this.waiting = (answer) => {
        clearTimeout(timer);
        resolve(answer);
      };
      link.connect(wanted).catch(() => this.cancel());
    });
    if (!tab || fits(tab, wanted)) return tab;
    this.refuse(tab);
  }
  /** The browser has one tab at a time, so the one before is gone as well. A click after this one stays. */
  refuse(tab: OpenTab) {
    if (tab.link.close()) this.events.letGo();
  }
  /** Nobody waits for a tab any more. */
  cancel() {
    const { waiting } = this;
    this.waiting = undefined;
    waiting?.();
  }
  /** The browser is told whether it may pass on the sound, and lets go of the tab. */
  hear(audio: boolean) {
    this.audio = audio;
    const { link } = this;
    if (this.outdated) return this.close();
    link?.hear(audio).catch(() => {
      if (this.link === link) this.drop();
    });
  }
  /** Lets go of the tab, also of one that is still connecting. */
  release() {
    // An old extension only knows how to end the whole line.
    if (this.outdated) this.close();
    else this.link?.release();
  }
  private drop() {
    this.close();
    this.events.dropped();
  }
  close() {
    this.visit = {};
    this.looking = undefined;
    this.counts = {};
    this.missing = undefined;
    this.link?.close();
    this.link = undefined;
    this.cancel();
  }
}
