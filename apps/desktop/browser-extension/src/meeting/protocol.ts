import type { LiveTabSettings } from "@nestor/contracts";
import type { MeetingApp, TabCapture, TabSettings } from "./types";

export function provider(
  url: string | null | undefined,
): MeetingApp | undefined {
  if (!url) return;
  let target;
  try {
    target = new URL(url);
  } catch {
    return;
  }
  if (
    target.protocol !== "https:" ||
    target.port ||
    target.username ||
    target.password
  )
    return;
  const domain = target.hostname;
  if (domain === "meet.google.com") return "Meet";
  if (
    ["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft"].includes(
      domain,
    )
  )
    return "Teams";
  if (/(?:^|\.)zoom\.(?:us|com)$/.test(domain)) return "Zoom";
}

/** What the address calls the meeting. Teams can leave it out. */
const names: Record<MeetingApp, RegExp> = {
  Meet: /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i,
  Teams: /\/(?:meet|meetup-join)\/([^/]+)/i,
  Zoom: /^\/(?:wc|j|meeting)\/(?:join\/)?(\d+)(?:\/|$)/i,
};

/** Tells whether two pages are the same meeting, without saying which one. */
export async function fingerprint(
  url: string | undefined,
): Promise<string | undefined> {
  const app = provider(url);
  const name = app && names[app].exec(new URL(url!).pathname)?.[1];
  if (!name) return;
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(app + ":" + name.toLowerCase()),
  );
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

type RequiredKey<T> = {
  [K in keyof T]-?: object extends Pick<T, K> ? never : K;
}[keyof T];
type OptionalKey<T> = Exclude<keyof T, RequiredKey<T>>;

const optional = [
  "participantAudio",
  "meetingChat",
  "cropPresentation",
] as const satisfies readonly OptionalKey<LiveTabSettings>[];
const flags = [
  "paused",
  "speakerNames",
  "detectSharing",
] as const satisfies readonly RequiredKey<LiveTabSettings>[];
/** Sent for Companion 0.3.0 only. */
type Old = "captionNames" | "visualSpeaker";
// A setting the desktop sends but this parser drops is a type error here.
type Unread = Exclude<
  keyof LiveTabSettings,
  (typeof flags)[number] | (typeof optional)[number] | Old
>;
type NoneUnread<Keys extends never> = Keys;
export type EverySettingRead = NoneUnread<Unread>;

const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);

export function parseCommand(
  raw: unknown,
): TabSettings | TabCapture | undefined {
  if (typeof raw !== "string" || raw.length > 1024) return;
  let value;
  try {
    value = JSON.parse(raw) as Record<string, unknown> | null;
  } catch {
    return;
  }
  if (
    value?.type === "settings" &&
    flags.every((key) => typeof value[key] === "boolean")
  )
    return Object.fromEntries(
      [
        "type",
        ...flags,
        ...optional.filter((key) => typeof value[key] === "boolean"),
      ].map((key) => [key, value[key]]),
    ) as unknown as TabSettings;
  if (value?.type === "capture" && uuid(value.id))
    return {
      type: "capture",
      id: value.id,
      ...(value.sample === true ? { sample: true } : {}),
      ...(value.sample === true && uuid(value.since)
        ? { since: value.since }
        : {}),
      ...(value.whole === true ? { whole: true } : {}),
      ...(value.reasons === true ? { reasons: true } : {}),
    };
}
