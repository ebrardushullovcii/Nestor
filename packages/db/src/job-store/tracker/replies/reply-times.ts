import type {
  ReplyCheckFinding,
  TrackerEventAtPrecision,
} from "@nestor/contracts";

const pad2 = (value: number) => String(value).padStart(2, "0");

export function dayInZone(ms: number, timeZone: string | undefined): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone?.trim() || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(ms);
    const part = (type: string) =>
      parts.find((entry) => entry.type === type)?.value;
    const [year, month, day] = [part("year"), part("month"), part("day")];
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // An unknown zone falls back to UTC below.
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/** Milliseconds the zone's wall clock is ahead of UTC at an instant. */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(ms);
  const part = (type: string) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  const wall = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
  return wall - Math.floor(ms / 1000) * 1000;
}

/** 12:00 on a calendar day in the person's time zone (UTC if it is unknown). */
function middayInZone(day: string, timeZone: string | undefined): number {
  const [year, month, date] = day.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const wallNoon = Date.UTC(year, month - 1, date, 12);
  try {
    const zone = timeZone?.trim() || "UTC";
    const first = wallNoon - zoneOffsetMs(wallNoon, zone);
    return wallNoon - zoneOffsetMs(first, zone);
  } catch {
    return wallNoon;
  }
}

const ISO_DAY_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/u;

const OFFSET_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/iu;

/**
 * When a reported message arrived, as precisely as the mailbox showed it.
 * Never more precise than the reader's facts: an exact moment when it gave
 * one (receivedAt, or a messageDate with a time and offset); otherwise the
 * calendar day of a YYYY-MM-DD messageDate, stored as midday that day in the
 * person's time zone and never later than `now`; otherwise unknown, stored as
 * `now` and marked so.
 */
export function replyEventTime(
  finding: Pick<ReplyCheckFinding, "receivedAt" | "messageRef">,
  timeZone: string | undefined,
  now: number,
): {
  at: number;
  precision: TrackerEventAtPrecision | null;
  day: string | null;
} {
  const received = parseTimestamp(finding.receivedAt);
  if (received !== null) {
    return {
      at: received,
      precision: null,
      day: dayInZone(received, timeZone),
    };
  }
  const raw = finding.messageRef.messageDate.normalize("NFKC").trim();
  if (OFFSET_DATE_TIME_RE.test(raw)) {
    const exact = parseTimestamp(raw);
    if (exact !== null) {
      return { at: exact, precision: null, day: dayInZone(exact, timeZone) };
    }
  }
  const match = ISO_DAY_PREFIX_RE.exec(raw);
  if (match) {
    const [day, year, month, date] = match as unknown as [
      string,
      string,
      string,
      string,
    ];
    const check = new Date(
      Date.UTC(Number(year), Number(month) - 1, Number(date)),
    );
    if (
      check.getUTCFullYear() === Number(year) &&
      check.getUTCMonth() === Number(month) - 1 &&
      check.getUTCDate() === Number(date)
    ) {
      return {
        at: Math.min(middayInZone(day, timeZone), now),
        precision: "day",
        day,
      };
    }
  }
  return { at: now, precision: "unknown", day: null };
}

/**
 * The calendar day a message arrived, in the person's time zone. The list
 * view can show only a date while the open thread shows the full time; both
 * name the same day, so both map to the same key.
 */
export function replyMessageDay(
  finding: Pick<ReplyCheckFinding, "receivedAt" | "messageRef">,
  timeZone?: string,
): string {
  const received = parseTimestamp(finding.receivedAt);
  if (received !== null) return dayInZone(received, timeZone);
  const raw = finding.messageRef.messageDate.normalize("NFKC").trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return raw;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return normalizeKeyPart(raw);
  if (/\d:\d{2}/u.test(raw)) return dayInZone(parsed, timeZone);
  // A date without a time parses as local midnight of that calendar day.
  const local = new Date(parsed);
  return `${local.getFullYear()}-${pad2(local.getMonth() + 1)}-${pad2(local.getDate())}`;
}

export function parseTimestamp(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeKeyPart(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}
