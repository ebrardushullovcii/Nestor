import type { LiveAudioApplication, LiveListedTab } from "@nestor/contracts";
import {
  meetingWindows,
  MeetingUnavailable,
  type MeetingTarget,
} from "@nestor/os-integration";
import { systemPreferences } from "electron";
import { randomUUID } from "node:crypto";
import { meetingHelper } from "./meeting-helper";
import { NoPicture } from "./meeting-words";
import {
  around,
  meetingsAmong,
  provider,
  tabRow,
  windowOrder,
  windowRow,
} from "./window-details";

/** Windows that look like a meeting, without asking for any permission. */
export async function seenWindows() {
  try {
    return meetingsAmong(await meetingWindows(meetingHelper(), true));
  } catch {
    return [];
  }
}

/** Meeting windows, best first. Asks for screen recording access if needed. */
export async function askedWindows() {
  const windows = await meetingWindows(meetingHelper()).catch(
    (error: unknown) => {
      throw new NoPicture(
        error instanceof MeetingUnavailable ? error.problem : "unavailable",
      );
    },
  );
  return meetingsAmong(windows).sort((a, b) => place(a) - place(b));
}

/** Teams can show what is shared in a window of its own; the call has only faces then. */
const place = ({ title, floating }: MeetingTarget) =>
  floating ? 2 : /^Shared content \|/.test(title) ? 0 : 1;

/** The same, without anyone asking. Undefined where that isn't allowed already, or fails. */
export async function knownWindows() {
  if (
    process.platform === "darwin" &&
    systemPreferences.getMediaAccessStatus("screen") !== "granted"
  )
    return;
  return askedWindows().catch(() => undefined);
}
export const allowedWindows = async () => (await knownWindows()) ?? [];

/** Marks the apps that have a meeting open. */
export async function withMeetings(apps: LiveAudioApplication[]) {
  const matches = await seenWindows();
  return apps.map((app) => {
    const target = matches.find(({ appId }) => appId === app.id);
    return target ? { ...app, suggestedFor: provider(target)! } : app;
  });
}

export type Choice = { window: MeetingTarget } | { tab: LiveListedTab };

/** The tabs and windows behind "Choose another". */
export class WindowList {
  private listed = new Map<string, Choice>();
  /** `every`: also the window around a listed tab, for when that tab gives no picture. */
  async read(openTabs: Promise<readonly LiveListedTab[]>, every: boolean) {
    const { listed } = this;
    const [tabs, windows] = await Promise.all([
      openTabs,
      meetingWindows(meetingHelper()),
    ]);
    if (listed !== this.listed) throw new Error("Call changed.");
    listed.clear();
    const add = (choice: Choice) => {
      const token = randomUUID();
      listed.set(token, choice);
      return token;
    };
    return [
      ...tabs.map((tab) => tabRow(add({ tab }), tab)),
      ...windows
        .filter((window) => every || !around(window, tabs))
        .map((window) => windowRow(add({ window }), window)),
    ].sort(windowOrder);
  }
  find(token: string) {
    return this.listed.get(token);
  }
  clear() {
    this.listed = new Map();
  }
}
