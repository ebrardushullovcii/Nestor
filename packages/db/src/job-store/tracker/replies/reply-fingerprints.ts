import type { ReplyCheckFinding, TrackerReplySource } from "@nestor/contracts";
import { createHash } from "node:crypto";
import type { JobStore } from "../../shared/store";
import {
  replyMessageDay,
  parseTimestamp,
  normalizeKeyPart,
} from "./reply-times";

// Reply and forward markers mail clients prepend (English, German, Nordic,
// Dutch, Romance, Polish, Turkish and others), optionally numbered ("Re[2]:").
const SUBJECT_PREFIX_RE =
  /^(?:\s*(?:re|fw|fwd|aw|wg|sv|vs|vb|antw|rif|r|tr|enc|res|rv|odp|pd|ynt|yn|atb)\s*(?:\[\d+\]|\(\d+\))?\s*:\s*)+/iu;

/** The subject without reply/forward prefixes, case and spacing. */
function normalizeReplySubject(subject: string): string {
  const normalized = normalizeKeyPart(subject);
  return (
    normalizeKeyPart(normalized.replace(SUBJECT_PREFIX_RE, "")) || normalized
  );
}

export type ReplyFingerprintInput = Pick<
  ReplyCheckFinding,
  "jobId" | "outcome" | "receivedAt" | "dueAt" | "messageRef"
>;

/**
 * One-way SHA-256 fingerprint for deduplicating processed employer replies across
 * repeat checks and app restarts. Raw email subjects, senders and dates are never stored.
 *
 * Identity is the role, what the message reported, its subject without
 * reply/forward prefixes and the day it arrived in the person's time zone, so
 * an undone update stays undone however the mailbox formats the same message.
 * A reschedule also keys on the new time, so two moves of one interview on the
 * same day stay distinct.
 */
export function computeReplyFingerprint(
  finding: ReplyFingerprintInput,
  timeZone?: string,
): string {
  const dueAt = parseTimestamp(finding.dueAt);
  const payload = JSON.stringify([
    "reply-v2",
    finding.jobId,
    finding.outcome,
    normalizeReplySubject(finding.messageRef.subjectKey),
    replyMessageDay(finding, timeZone),
    finding.outcome === "interview_rescheduled" && dueAt !== null
      ? Math.floor(dueAt / 60_000)
      : null,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

type BoardFingerprintInput = Pick<
  ReplyCheckFinding,
  "jobId" | "outcome" | "dueAt"
>;

/**
 * One-way fingerprint for an application status a signed-in job board showed.
 * A board shows where an application stands, not a dated message, so its
 * identity is the role and that outcome only: the board's wording, a missing
 * or changed date and repeated checks all map to the same key, and an undone
 * board change stays undone. A reschedule also keys on the new time, as mail
 * does. Kept apart from mail fingerprints, so neither hides the other.
 */
function computeBoardFingerprint(finding: BoardFingerprintInput): string {
  const dueAt = parseTimestamp(finding.dueAt);
  const payload = JSON.stringify([
    "board-v1",
    finding.jobId,
    finding.outcome,
    finding.outcome === "interview_rescheduled" && dueAt !== null
      ? Math.floor(dueAt / 60_000)
      : null,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

/** The dedupe key a finding from `source` is recorded under. */
export function replyFindingFingerprint(
  finding: ReplyFingerprintInput,
  timeZone: string | undefined,
  source: TrackerReplySource,
): string {
  return source === "board"
    ? computeBoardFingerprint(finding)
    : computeReplyFingerprint(finding, timeZone);
}

/** The fingerprint earlier versions stored, so their records still count. */
function computeLegacyReplyFingerprint(finding: ReplyFingerprintInput): string {
  const { subjectKey, messageDate } = finding.messageRef;
  const received =
    parseTimestamp(finding.receivedAt) ?? parseTimestamp(messageDate);
  const payload = JSON.stringify([
    finding.jobId,
    normalizeKeyPart(subjectKey),
    received === null
      ? normalizeKeyPart(messageDate)
      : Math.floor(received / 1000),
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

export function processedReplyRecord(
  store: JobStore,
  finding: ReplyFingerprintInput,
  timeZone: string | undefined,
  source: TrackerReplySource,
): { event_id: number | null } | undefined {
  if (source === "board") {
    return store
      .sql("SELECT event_id FROM tracker_reply_dedupe WHERE fingerprint = ?")
      .get(computeBoardFingerprint(finding)) as
      | { event_id: number | null }
      | undefined;
  }
  return store
    .sql(
      `SELECT event_id FROM tracker_reply_dedupe WHERE fingerprint IN (?, ?)
       ORDER BY recorded_at DESC LIMIT 1`,
    )
    .get(
      computeReplyFingerprint(finding, timeZone),
      computeLegacyReplyFingerprint(finding),
    ) as { event_id: number | null } | undefined;
}

/**
 * Whether a check already recorded (or the person undid) this message, or,
 * for `source` "board", this role's board status.
 */
export function isReplyMessageProcessed(
  store: JobStore,
  finding: ReplyFingerprintInput,
  timeZone?: string,
  source: TrackerReplySource = "mailbox",
): boolean {
  return processedReplyRecord(store, finding, timeZone, source) !== undefined;
}
