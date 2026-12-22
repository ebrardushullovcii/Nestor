import { LiveTabCountsSchema, type LiveTabCounts } from "@nestor/contracts";
import { loadCompanionRelay } from "../../services/browser/companion/load-companion-relay";
import {
  callLink,
  type ConnectedTab,
  type MeetingLink,
  type WantedTab,
} from "./call-link";
import { OLD_EXTENSION } from "./meeting-problems";

/** Longer than the browser needs to open a tab for pictures. */
const CONNECT_MS = 6000;

/** The paired browser during a call: which meetings are open, and connecting one. */
export class MeetingStandby {
  private link: ReturnType<typeof callLink> | undefined;
  private opening = false;
  private generation = 0;
  private waiting: ((connected: boolean) => void) | undefined;
  counts: LiveTabCounts | undefined;
  /** The browser still runs an extension from before this Nestor. */
  private outdated = false;
  constructor(
    private readonly connected: (link: MeetingLink, tab: ConnectedTab) => void,
  ) {}
  ready() {
    return !!this.link;
  }
  note(kind: "tab" | "window") {
    return this.outdated && kind === "tab" ? OLD_EXTENSION : undefined;
  }
  /** Opens the line when a browser is paired and online, and looks for meetings. */
  async refresh(audio: boolean) {
    if (this.opening) return;
    this.opening = true;
    const generation = this.generation;
    try {
      const relay = await loadCompanionRelay();
      const { pinnedBrowserId: id, connected } = relay.getPinnedState();
      if (generation !== this.generation) return;
      if (!id || !connected) {
        this.counts = undefined;
        return;
      }
      this.outdated = !!relay
        .status()
        .pairedBrowsers.find((browser) => browser.id === id)?.updateRequired;
      if (!this.link) await this.open(relay, audio, generation);
      const result = await relay.rpc(
        id,
        "meeting.control",
        { command: { type: "discover" } },
        2000,
      );
      if (generation !== this.generation) return;
      const counts = LiveTabCountsSchema.parse(result.counts);
      this.counts = Object.keys(counts).length ? counts : undefined;
    } catch {
      // Offline, or an older Companion. The meeting window still works.
      if (generation === this.generation) this.counts = undefined;
    } finally {
      this.opening = false;
    }
  }
  private async open(
    relay: Awaited<ReturnType<typeof loadCompanionRelay>>,
    audio: boolean,
    generation: number,
  ) {
    const link = callLink(relay, audio, {
      connected: (tab, info) => {
        this.connected(tab, info);
        this.settle(true);
      },
      refused: () => this.settle(false),
      ended: () => {
        if (this.link === link) this.link = undefined;
        this.settle(false);
      },
    });
    this.link = link;
    try {
      await link.ready;
    } catch (error) {
      link.close();
      if (this.link === link) this.link = undefined;
      throw error;
    }
    if (generation !== this.generation) link.close();
  }
  /** Asks for the meeting tab. False when there is none to connect. */
  async connect(audio: boolean, wanted: WantedTab) {
    await this.refresh(audio);
    const { link } = this;
    if (!link || !this.counts) return false;
    // It would take any meeting for the one that was lost.
    if (wanted.lost && this.outdated) return false;
    this.settle(false);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.settle(false), CONNECT_MS);
      this.waiting = (connected) => {
        clearTimeout(timer);
        resolve(connected);
      };
      link.connect(wanted).catch(() => this.settle(false));
    });
  }
  private settle(connected: boolean) {
    const { waiting } = this;
    this.waiting = undefined;
    waiting?.(connected);
  }
  stop() {
    this.generation++;
    this.counts = undefined;
    this.link?.close();
    this.link = undefined;
    this.settle(false);
  }
}
