import type { LiveMeetingWindow } from "@nestor/contracts";
import type { MeetingTarget } from "@nestor/os-integration";

export function provider({ title, appName }: MeetingTarget) {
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

const names = {
  Meet: "Google Meet",
  Teams: "Microsoft Teams",
  Zoom: "Zoom",
} as const;
/** Page and window titles can name people and meetings, so say only the service. */
export const friendlyName = (app: string) =>
  app === "Meet" || app === "Teams" || app === "Zoom" ? names[app] : app;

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
