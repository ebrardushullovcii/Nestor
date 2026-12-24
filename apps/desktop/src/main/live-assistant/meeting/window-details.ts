import type {
  LiveListedTab,
  LiveMeetingApp,
  LiveMeetingWindow,
} from "@nestor/contracts";
import type { MeetingTarget } from "@nestor/os-integration";
import { createHash } from "node:crypto";
import type { ConnectedTab } from "./call-link";

/** "Weekly sync | Microsoft Teams", with an unread count or the browser's name around it. */
const teamsTitle =
  /^(?:\(\d+\)\s*)?([^|]+?)\s*\|(?:.*\|)?\s*Microsoft Teams\s*(?:$|[-–—]|and \d)/;
/** Any other name is a call. Before joining it isn't one yet: its window is renamed then, which loses it. */
const teamsPage =
  /^(?:meeting join|meet|calendar|chat|calls|activity|teams(?: and channels)?|files|onedrive|copilot|apps|community|communities|people|assignments|settings|search|approvals|planner|sharing control bar)$/i;

export const inSight = ({ hidden }: MeetingTarget) => !hidden;

/** Teams in English, so its pages can be told from calls: "Kalender" would pass for one. */
const teamsInEnglish = ({ title }: MeetingTarget) => {
  const name = teamsTitle.exec(title)?.[1];
  return (
    !!name && (teamsPage.test(name) || /\b(?:meeting|meet|call)\b/i.test(title))
  );
};
/** The windows that are a meeting. A minimised one still tells Teams' language. */
export function meetingsAmong(windows: readonly MeetingTarget[]) {
  const english = windows.some(teamsInEnglish);
  return windows.filter(inSight).filter((window) => {
    const app = provider(window);
    return app === "Teams" ? english : !!app;
  });
}

export function provider({ title }: MeetingTarget): LiveMeetingApp | undefined {
  const inTeams = teamsTitle.exec(title)?.[1];
  // Teams has a page called Meet, which is not Google's.
  if (inTeams) return teamsPage.test(inTeams) ? undefined : "Teams";
  if (/\b(?:zoom meeting|zoom webinar)\b/i.test(title)) return "Zoom";
  if (
    /\b(?:google meet\s*[-–—|]|meet\s*[-–—|]\s*\S|[a-z]{3}-[a-z]{4}-[a-z]{3} .*google meet)/i.test(
      title,
    )
  )
    return "Meet";
}

/** The same fingerprint the browser makes. Only Google Meet puts it in a title. */
export function fingerprint({ title }: Pick<MeetingTarget, "title">) {
  const code = /\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/.exec(title)?.[0];
  return code && createHash("sha256").update(`Meet:${code}`).digest("hex");
}

/** The browser tab that would show the same meeting, where that is certain. */
export function sameTab(target: MeetingTarget): ConnectedTab | undefined {
  const meeting = fingerprint(target);
  return meeting ? { app: "Meet", meeting } : undefined;
}

/** Nothing says that these are two meetings. Not every address or title names its own. */
export const maybeSame = (a: ConnectedTab, b: ConnectedTab) =>
  a.app === b.app && (!a.meeting || !b.meeting || a.meeting === b.meeting);

/**
 * A call in the app itself, so not the window around a browser tab, that doesn't
 * say which one it is. An app installed from a browser is still its tab.
 */
export function inApp(target: MeetingTarget) {
  const app = provider(target);
  const { appId = "", appName = app } = target;
  const own = !!app && !!appName?.toLowerCase().includes(app.toLowerCase());
  return own && !appId.includes(".app.") && !fingerprint(target);
}

/** Teams can show what is shared in a window of its own. The call has only faces then. */
export const isShared = ({ title }: MeetingTarget) =>
  /^Shared content \|.*Microsoft Teams/.test(title);

/** How many different meetings these windows show. An app is in one at a time. */
export const meetingCount = (windows: readonly MeetingTarget[]) =>
  new Set(
    windows.map((target) => {
      const app = provider(target);
      return app === "Meet"
        ? (fingerprint(target) ?? target.title)
        : `${app} ${target.pid}`;
    }),
  ).size;

const names = {
  Meet: "Google Meet",
  Teams: "Microsoft Teams",
  Zoom: "Zoom",
} as const;
/** Page and window titles can name people and meetings, so say only the service. */
export const friendlyName = (app: LiveMeetingApp) => names[app];

/** A row for a tab in the same chooser. */
export const tabRow = (
  token: string,
  { app, title }: LiveListedTab,
): LiveMeetingWindow => ({
  token,
  title: title || friendlyName(app),
  meeting: app,
  tab: true,
});

/** The browser window with one of these tabs in front: the same meeting once more. */
export function around(
  target: MeetingTarget,
  tabs: readonly LiveListedTab[],
): boolean {
  if (!provider(target) || inApp(target)) return false;
  const meeting = fingerprint(target);
  const behind = (title: string) =>
    target.title.startsWith(title) &&
    /^(?:$|\s*[-–—])/u.test(target.title.slice(title.length));
  return tabs.some((tab) =>
    meeting || fingerprint(tab)
      ? meeting === fingerprint(tab)
      : !!tab.title && behind(tab.title),
  );
}

/** A row for the window chooser. */
export function windowRow(
  token: string,
  target: MeetingTarget,
): LiveMeetingWindow {
  const meeting = provider(target);
  return {
    token,
    title: target.title,
    ...(target.appName ? { app: target.appName } : {}),
    ...(meeting ? { meeting } : {}),
    ...(target.floating ? { floating: true } : {}),
  };
}

/** Meetings first, and a full window before its picture-in-picture. */
export const windowOrder = (a: LiveMeetingWindow, b: LiveMeetingWindow) =>
  rank(a) - rank(b);
const rank = ({ meeting, floating }: LiveMeetingWindow) =>
  meeting ? (floating ? 1 : 0) : 2;
