import type { LiveAudioApplication, LiveListedTab } from "@nestor/contracts";
import {
  meetingWindows,
  MeetingUnavailable,
  type MeetingTarget,
} from "@nestor/os-integration";
import { systemPreferences } from "electron";
import { randomUUID } from "node:crypto";
import { meetingHelper } from "../native-helpers";
import { NoPicture } from "./meeting-words";
import {
  around,
  inApp,
  inSight,
  isShared,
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

/** The shared screen in a window of its own closes with the sharing, the call doesn't. */
const place = (target: MeetingTarget) =>
  target.floating ? 2 : isShared(target) ? 1 : 0;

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

/** Windows leaves the sound of a call out when only its app is listened to. A browser's is there. */
const isSilentAlone = (target: MeetingTarget) =>
  process.platform === "win32" && inApp(target);

/** Marks the apps that have a meeting open and can be heard alone. */
export async function withMeetings(apps: LiveAudioApplication[]) {
  const matches = (await seenWindows()).filter((one) => !isSilentAlone(one));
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
        .filter((window) => inSight(window) && (every || !around(window, tabs)))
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
