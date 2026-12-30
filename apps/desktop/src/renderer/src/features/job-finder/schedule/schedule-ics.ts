import type { ScheduleEventItem } from "@nestor/contracts";

import { addDays, dueDate, isDateOnly, isWebUrl } from "../application-detail/schedule-model";

/**
 * A local RFC 5545 calendar file for one Schedule entry, written in the
 * renderer and saved through the browser's own download: nothing leaves the
 * machine. A timed entry is an exact UTC instant; a date-only deadline is an
 * all-day `VALUE=DATE` entry, never a made-up time.
 */

const CRLF = "\r\n";
const INTERVIEW_MINUTES = 60;

const pad = (value: number, size = 2) => String(value).padStart(size, "0");

/** `YYYYMMDDTHHMMSSZ` in UTC. */
function utcStamp(date: Date): string {
  return (
    `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

/** `YYYYMMDD` for the person's local calendar day. */
function localDate(date: Date): string {
  return `${pad(date.getFullYear(), 4)}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

/** TEXT value escaping (RFC 5545 §3.3.11). */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/gu, "\\\\")
    .replace(/;/gu, "\\;")
    .replace(/,/gu, "\\,")
    .replace(/\r\n|\r|\n/gu, "\\n");
}

const encoder = new TextEncoder();

/**
 * Folds a content line at 75 octets (RFC 5545 §3.1), never inside a UTF-8
 * sequence; continuation lines start with one space.
 */
export function foldIcsLine(line: string): string {
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (size + bytes > limit) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

function eventLines(item: ScheduleEventItem, now: Date): string[] {
  const event = item.event;
  const due = dueDate(event);
  if (!due) return [];
  const lines = [
    "BEGIN:VEVENT",
    `UID:nestor-tracker-event-${event.id}@nestor.local`,
    `DTSTAMP:${utcStamp(now)}`,
  ];
  if (isDateOnly(event)) {
    lines.push(
      `DTSTART;VALUE=DATE:${localDate(due)}`,
      `DTEND;VALUE=DATE:${localDate(addDays(due, 1))}`,
      "TRANSP:TRANSPARENT",
    );
  } else if (event.kind === "interview") {
    lines.push(
      `DTSTART:${utcStamp(due)}`,
      `DTEND:${utcStamp(new Date(due.getTime() + INTERVIEW_MINUTES * 60_000))}`,
    );
  } else {
    // A deadline is a moment: with no DTEND it ends where it starts (§3.6.1).
    lines.push(`DTSTART:${utcStamp(due)}`, "TRANSP:TRANSPARENT");
  }
  const summary = `${item.company} · ${event.title}`;
  lines.push(`SUMMARY:${escapeIcsText(summary)}`);
  const description = [
    `${item.title} at ${item.company}`,
    event.body?.trim() ?? "",
    isWebUrl(event.place) ? event.place.trim() : "",
  ]
    .filter(Boolean)
    .join("\n");
  lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
  const place = event.place?.trim();
  if (place) lines.push(`LOCATION:${escapeIcsText(place)}`);
  if (isWebUrl(place)) lines.push(`URL:${place}`);
  if (event.kind === "interview" && !isDateOnly(event)) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(summary)}`,
      "TRIGGER:-PT15M",
      "END:VALARM",
    );
  }
  lines.push("END:VEVENT");
  return lines;
}

/** One VCALENDAR with a VEVENT per dated entry, CRLF line endings. */
export function buildScheduleIcs(
  items: readonly ScheduleEventItem[],
  now: Date = new Date(),
): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Nestor//Schedule//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...items.flatMap((item) => eventLines(item, now)),
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join(CRLF)}${CRLF}`;
}

function slug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "");
}

export function icsFileName(item: ScheduleEventItem): string {
  const name = [slug(item.company), slug(item.event.title)]
    .filter(Boolean)
    .join("-");
  return `${name || "nestor-event"}.ics`;
}

/** Saves the entry as an `.ics` file through the window's download. */
export function downloadScheduleIcs(item: ScheduleEventItem): void {
  const url = URL.createObjectURL(
    new Blob([buildScheduleIcs([item])], {
      type: "text/calendar;charset=utf-8",
    }),
  );
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = icsFileName(item);
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}
