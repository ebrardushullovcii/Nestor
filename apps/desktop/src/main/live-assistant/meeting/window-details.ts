import type { LiveMeetingApp, LiveMeetingWindow } from "@nestor/contracts";
import type { MeetingTarget } from "@nestor/os-integration";
import { createHash } from "node:crypto";

export function provider({
  title,
  appName,
}: MeetingTarget): LiveMeetingApp | undefined {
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

/** The same fingerprint the browser makes. Only Google Meet puts it in a title. */
export function fingerprint({ title }: MeetingTarget) {
  const code = /\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/.exec(title)?.[0];
  return code && createHash("sha256").update(`Meet:${code}`).digest("hex");
}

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
