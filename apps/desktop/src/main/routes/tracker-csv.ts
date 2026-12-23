import {
  TRACKER_STATUS_LABEL,
  describeApplicationStatus,
  type SentApplication,
  type TrackerRow,
} from "@nestor/contracts";

function csvCell(value: string | null): string {
  const text = value ?? "";
  return /[",\n\r]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The person's own calendar day, as the screen shows it. */
export function localDay(iso: string): string {
  const at = new Date(iso);
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** Local wall-clock time with its UTC offset, so a spreadsheet can't misread it. */
export function localDateTime(iso: string): string {
  const at = new Date(iso);
  const offset = -at.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const hours = pad(Math.floor(Math.abs(offset) / 60));
  return `${localDay(iso)} ${pad(at.getHours())}:${pad(at.getMinutes())} ${sign}${hours}:${pad(Math.abs(offset) % 60)}`;
}

const capitalized = (value: string) =>
  `${value[0]!.toUpperCase()}${value.slice(1)}`;

type Column = readonly [
  header: string,
  read: (row: TrackerRow, sent: SentApplication | undefined) => string | null,
];

const CSV_COLUMNS: readonly Column[] = [
  ["Company", (row) => row.company],
  ["Job", (row) => row.title],
  ["Location", (row) => row.location],
  // The words the row itself shows: its hiring stage once sent, and before
  // that where it stands ("Needs you", "Ready to send", "Stopped").
  [
    "Status",
    (row) =>
      row.lane === "sent"
        ? TRACKER_STATUS_LABEL[row.status]
        : describeApplicationStatus(row).label,
  ],
  [
    "Status since",
    (row) => row.statusAtPrecision === "unknown"
      ? `Recorded ${localDay(row.statusAt)}`
      : localDay(row.statusAt),
  ],
  ["Applied", (row) => (row.appliedAt ? localDay(row.appliedAt) : null)],
  ["Next", (row) => row.nextTitle],
  ["Next on", (row) => (row.nextAt ? localDateTime(row.nextAt) : null)],
  ["Tags", (row) => row.tags.join("; ")],
  // From here on: how far it got, and what was true when it was sent. A blank
  // is a fact that was not recorded then, never today's value.
  [
    "Furthest step",
    (_row, sent) => (sent ? TRACKER_STATUS_LABEL[sent.furthestStep] : null),
  ],
  [
    "Sent at",
    (_row, sent) => (sent ? localDateTime(sent.record.sentAt) : null),
  ],
  [
    "Sent by",
    (_row, sent) =>
      sent?.record.sentBy
        ? { app: "Nestor", person: "You" }[sent.record.sentBy]
        : null,
  ],
  [
    "Fit when sent",
    (_row, sent) => (sent?.record.fit ? String(sent.record.fit.score) : null),
  ],
  [
    "Fit reason when sent",
    (_row, sent) =>
      sent?.record.fit?.short ?? sent?.record.fit?.summary ?? null,
  ],
  [
    "Fit scorer version",
    (_row, sent) =>
      sent?.record.fit?.scorerVersion
        ? String(sent.record.fit.scorerVersion)
        : null,
  ],
  [
    "Posted",
    (_row, sent) =>
      sent?.record.postedAt ? localDay(sent.record.postedAt) : null,
  ],
  [
    "Posting age when sent (days)",
    (_row, sent) =>
      sent && sent.record.postingAgeDays !== null
        ? String(sent.record.postingAgeDays)
        : null,
  ],
  ["Found on", (_row, sent) => sent?.record.foundOn ?? null],
  ["Sent to", (_row, sent) => sent?.record.sentTo ?? null],
  [
    "Resume level",
    (_row, sent) =>
      sent?.record.resume?.level ? capitalized(sent.record.resume.level) : null,
  ],
  ["Resume file", (_row, sent) => sent?.record.resume?.fileName ?? null],
  ["Resume SHA-256", (_row, sent) => sent?.record.resume?.sha256 ?? null],
  [
    "Resume file known from",
    (_row, sent) =>
      sent?.record.resume
        ? {
            send_ledger: "The send itself",
            prepared: "The prepared form",
          }[sent.record.resume.basis]
        : null,
  ],
  [
    "Send facts recorded",
    (_row, sent) =>
      sent ? { send: "At send", backfill: "Later" }[sent.record.capture] : null,
  ],
];

/**
 * Applications as CSV, with dates and times as the person sees them. `sent`
 * holds each sent application's send record and furthest step, by job.
 */
export function trackerCsv(
  rows: Iterable<TrackerRow>,
  sent: ReadonlyMap<number, SentApplication> = new Map(),
): string {
  const lines = [CSV_COLUMNS.map(([header]) => header).join(",")];
  for (const row of rows) {
    const record = sent.get(row.id);
    lines.push(
      CSV_COLUMNS.map(([, read]) => csvCell(read(row, record))).join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
