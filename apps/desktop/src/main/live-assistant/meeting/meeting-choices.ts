import type {
  LiveAudioApplication,
  LiveMeetingOptions,
  LiveMeetingTabAction,
} from "@nestor/contracts";
import { meetingWindows, type MeetingTarget } from "@nestor/os-integration";
import { LiveTabCountsSchema, type LiveTabCounts } from "@nestor/contracts";
import { app } from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { loadCompanionRelay } from "../../services/browser/companion/load-companion-relay";
import { pairTab, type MeetingLink } from "./tab-pairing";

export function meetingHelper() {
  if (process.platform !== "win32" && process.platform !== "darwin")
    throw new Error("Meeting windows require macOS or Windows.");
  return path.join(
    app.isPackaged
      ? process.resourcesPath
      : path.join(app.getAppPath(), "dist"),
    process.platform === "win32" ? "meeting-window.exe" : "meeting-window",
  );
}

function provider({ title, appName }: MeetingTarget) {
  if (
    /\b(?:meeting|meet|call)\b/i.test(title) &&
    /\bteams\b/i.test(title + " " + (appName ?? ""))
  )
    return "Teams";
  if (/\b(?:zoom meeting|zoom webinar)\b/i.test(title)) return "Zoom";
  if (
    /\b(?:google meet\s*[-–—|]|meet\s*[-–—|]\s*\S|[a-z]{3}-[a-z]{4}-[a-z]{3} .*google meet)/i.test(
      title,
    )
  )
    return "Meet";
}

async function discover() {
  try {
    return (await meetingWindows(meetingHelper(), true)).filter(provider);
  } catch {
    return [];
  }
}

type Events = {
  options: (options: LiveMeetingOptions) => void;
  connect: (client: MeetingLink, title: string) => void;
};

export class MeetingChoices {
  private tabs: LiveTabCounts | undefined;
  private generation = 0;
  private options = new Map<string, MeetingTarget>();
  private suggested = new Map<string, MeetingTarget>();
  private cancel: (() => void) | undefined;
  private until: number | null = null;
  constructor(private readonly events: Events) {}
  pairing() {
    return !!this.cancel;
  }
  state(): LiveMeetingOptions {
    return {
      ...(this.tabs ? { tabs: this.tabs } : {}),
      pairingUntil: this.until,
      suggestions: Array.from(this.suggested, ([token, { title }]) => ({
        token,
        title,
      })),
    };
  }
  private publish() {
    this.events.options(this.state());
  }
  resolve(token: string) {
    return this.options.get(token) ?? this.suggested.get(token);
  }
  async list() {
    const generation = this.generation;
    const windows = await meetingWindows(meetingHelper());
    if (generation !== this.generation) throw new Error("Call changed.");
    this.options.clear();
    return windows.map((target) => {
      const token = randomUUID();
      this.options.set(token, target);
      return { token, title: target.title };
    });
  }
  async suggest() {
    const generation = this.generation;
    void this.discoverTabs(generation);
    const matches = await discover();
    if (generation !== this.generation) return;
    for (const match of matches.slice(0, 3))
      this.suggested.set(randomUUID(), match);
    if (this.suggested.size) this.publish();
  }
  private async discoverTabs(generation: number) {
    try {
      const relay = await loadCompanionRelay();
      if (this.generation !== generation) return;
      const { pinnedBrowserId: id, connected } = relay.getPinnedState();
      if (!id || !connected) return;
      const result = await relay.rpc(
        id,
        "meeting.control",
        { command: { type: "discover" } },
        2000,
      );
      const tabs = LiveTabCountsSchema.parse(result.counts);
      if (
        this.generation !== generation ||
        relay.getPinnedState().pinnedBrowserId !== id ||
        !Object.keys(tabs).length
      )
        return;
      this.tabs = tabs;
      this.publish();
    } catch {
      /* An offline or older Companion still allows native suggestions. */
    }
  }
  async audio(apps: LiveAudioApplication[]) {
    const matches = await discover();
    return apps.map((app) => {
      const target = matches.find((m) => m.appId === app.id);
      return target ? { ...app, suggestedFor: provider(target)! } : app;
    });
  }
  reset() {
    this.generation++;
    this.options.clear();
    const changed = this.suggested.size || this.until || this.tabs;
    this.tabs = undefined;
    this.suggested.clear();
    this.cancel?.();
    this.cancel = undefined;
    this.until = null;
    if (changed) this.publish();
  }
  async action(action: LiveMeetingTabAction, audio: boolean) {
    if (action === "folder") {
      const result = await (await loadCompanionRelay()).revealExtensionFolder();
      if (!result.launched) throw new Error(result.detail);
      return;
    }
    this.reset();
    if (action === "cancel") return;
    // Block display screenshots immediately, including during lazy startup.
    const generation = this.generation;
    const waiting = new AbortController();
    this.cancel = () => waiting.abort();
    try {
      const relay = await loadCompanionRelay();
      await relay.waitForMeetingBrowser(waiting.signal);
      if (generation !== this.generation) return;
      const pairing = pairTab(relay, audio, {
        expired: () => this.reset(),
        connected: (link, title) => {
          this.cancel = undefined;
          this.events.connect(link, title);
        },
      });
      this.cancel = pairing.close;
      const until = Date.now() + 120000;
      await pairing.ready;
      if (generation !== this.generation) return;
      this.until = until;
      this.publish();
    } catch (error) {
      if (generation === this.generation) this.reset();
      throw error;
    }
  }
}
