import { isOwnSendReportKey } from "@nestor/contracts";
import { STANDING_SEND_OF_ROW } from "../ledger/send-identity";
import type { Statements } from "../../shared/statements";
import type { JobStore } from "../../shared/store";
import { fitAsOf, scorerVersionOf } from "./send-record-fit";
import { readArtifacts, readPress, readLedger } from "./send-record-inputs";
import { preparedBy, describeResume } from "./send-record-resume";
import {
  type SentRow,
  type Receipt,
  type LedgerRead,
  type ResumeFact,
  readReceipt,
} from "./send-record-data";

type SendRecordCapture = "send" | "backfill";

/** The attempt a receipt names (`application_<id>_attempt_<n>`). */
function receiptAttempt(
  applicationId: number,
  resultId: string | null,
): number | null {
  const match = /^application_(\d+)_attempt_(\d+)$/u.exec(resultId ?? "");
  if (!match || Number(match[1]) !== applicationId) return null;
  const attempt = Number(match[2]);
  return Number.isSafeInteger(attempt) ? attempt : null;
}

function hostOf(origin: string | null): string | null {
  if (!origin) return null;
  const parsed = URL.parse(origin);
  return parsed && ["http:", "https:"].includes(parsed.protocol)
    ? parsed.host.toLowerCase()
    : null;
}

/**
 * How the store knows a send. `receipt` confirms it: the row's own, or the
 * one confirmed press the ledger holds for a row that has none. `ownSend`
 * says the person made it themselves and reported it, so no press of ours
 * was that send, whichever send call their report names.
 */
interface Sent {
  receipt: Receipt | null;
  ownSend: boolean;
}

/**
 * Reads how a sent row was sent. The person's report can carry the key of a
 * send call (the service fills it in from the row's last receipt), and that
 * call may be one the site refused. So a receipt confirmed on their word
 * alone is of that call only where the ledger holds the confirmation itself,
 * or a send under that key that went out or may have. Otherwise it is their
 * own send.
 */
function readSent(row: SentRow, ledger: LedgerRead): Sent {
  const own = readReceipt(row.submission_outcome_json);
  const confirmed = own?.outcome === "submitted" ? own : null;
  if (!confirmed) return { receipt: ledger.confirmation(row), ownSend: false };
  return {
    receipt: confirmed,
    ownSend: confirmed.confirmedByPerson && !ledger.holds(confirmed),
  };
}

/**
 * Which file went out and where, as far as the store can tie either to this
 * send. A confirmed press names both. The person's own send names the page
 * they reported and is taken to have carried the form prepared for it.
 * Without a receipt, every press the application ever made and the form it
 * had prepared by then must agree; where they differ, it is not known.
 */
function sendFacts(
  sql: Statements,
  row: SentRow,
  sent: Sent,
  attempt: number,
  ledger: LedgerRead,
): { resume: ResumeFact | null; sentTo: string | null } {
  const artifacts = readArtifacts(sql, row.id);
  const ownArtifact = (of: number) =>
    artifacts.find((artifact) => artifact.attempt === of && artifact.sha256);
  if (sent.receipt) {
    const press = sent.ownSend ? null : readPress(sql, row.id, sent.receipt);
    const prepared = press?.sha256 ? null : ownArtifact(attempt);
    return {
      resume: press?.sha256
        ? describeResume(
            sql,
            row,
            artifacts,
            press.sha256,
            attempt,
            "send_ledger",
          )
        : prepared?.sha256
          ? describeResume(
              sql,
              row,
              artifacts,
              prepared.sha256,
              attempt,
              "prepared",
            )
          : null,
      sentTo: hostOf(press?.origin ?? sent.receipt.origins.at(-1) ?? null),
    };
  }
  const presses = ledger.presses(row.id);
  const form = preparedBy(sql, row.id, attempt, row.submitted_at);
  const prepared = form ? ownArtifact(attempt) : undefined;
  const pressed = new Set(presses.flatMap((press) => press.sha256 ?? []));
  const agrees = (sha256: string) =>
    !prepared || prepared.sha256 === sha256 || prepared.docxSha256 === sha256;
  const only = pressed.size === 1 ? [...pressed][0]! : null;
  const origins = new Set(
    [...presses.map((press) => press.origin), form?.origin ?? null].flatMap(
      (origin) => hostOf(origin) ?? [],
    ),
  );
  return {
    resume:
      only && agrees(only)
        ? describeResume(sql, row, artifacts, only, attempt, "send_ledger")
        : pressed.size === 0 && prepared?.sha256
          ? describeResume(
              sql,
              row,
              artifacts,
              prepared.sha256,
              attempt,
              "prepared",
            )
          : null,
    sentTo: origins.size === 1 ? [...origins][0]! : null,
  };
}

function sentBy(sql: Statements, sent: Sent): "app" | "person" | null {
  if (sent.ownSend) return "person";
  const key = sent.receipt?.idempotencyKey;
  if (!key) return null;
  // The app arms a marker before each press of its own.
  if (sql("SELECT 1 FROM send_markers WHERE idempotency_key = ?").get(key))
    return "app";
  // The person's press in the app's window has its own key and no marker.
  return key.startsWith("person_") ? "person" : null;
}

const HAS_STANDING_SEND = `EXISTS (
  SELECT 1 FROM application_standing_sends p
  JOIN application_sends r
    ON r.application_id = p.application_id AND r.send_no = p.send_no
  WHERE ${STANDING_SEND_OF_ROW})`;

/**
 * Names the send a sent application has now, and writes that send's record
 * if it has none: once, with every fact as of the moment it was sent. A fact
 * the store can no longer tie to that moment stays NULL. Returns whether a
 * record was written.
 *
 * A send call is one send however often it is confirmed, so a row confirmed
 * again keeps the record written at its first confirmation. Any other send
 * is the one its row dates it: a report taken back and made again is another
 * send, with a record of its own.
 */
function recordApplicationSend(
  store: JobStore,
  applicationId: number,
  capture: SendRecordCapture,
  now = Date.now(),
  ledger = readLedger(store.sql),
): boolean {
  const { sql } = store;
  return store.transaction(() => {
    const row = sql(`SELECT a.id, a.job_id, a.attempt, a.submitted_at,
        a.submission_outcome_id, a.submission_outcome_json,
        j.company, j.title, j.url, j.posted_at, j.source_label, d.fit_json
      FROM applications a JOIN jobs j ON j.id = a.job_id
      LEFT JOIN job_details d ON d.job_id = j.id
      WHERE a.id = ? AND a.state = 'submitted' AND a.submitted_at IS NOT NULL
        AND NOT ${HAS_STANDING_SEND}`).get(applicationId) as
      | SentRow
      | undefined;
    if (!row) return false;
    const sent = readSent(row, ledger);
    // A report names itself, so a check that confirms it later finds this
    // record again. One that carries a refused press's key names no send.
    const key = sent.receipt?.idempotencyKey ?? null;
    const callKey = sent.ownSend && !isOwnSendReportKey(key) ? null : key;
    // The receipt names the attempt that sent it. Without one (a send
    // projected from the ledger by an older build), it is the row's.
    const attempt =
      receiptAttempt(row.id, sent.receipt?.resultId ?? null) ?? row.attempt;
    const sends = sql(`SELECT send_no, call_key, attempt, sent_at
      FROM application_sends WHERE application_id = ? ORDER BY send_no`).all(
      row.id,
    ) as {
      send_no: number;
      call_key: string | null;
      attempt: number;
      sent_at: number;
    }[];
    const recorded = sends.find((send) =>
      callKey === null
        ? send.call_key === null &&
          send.attempt === attempt &&
          send.sent_at === row.submitted_at
        : send.call_key === callKey,
    );
    const sendNo = recorded?.send_no ?? (sends.at(-1)?.send_no ?? 0) + 1;
    if (!recorded) {
      const fit = fitAsOf(sql, row.job_id, row.fit_json, row.submitted_at);
      const { resume, sentTo } = sendFacts(sql, row, sent, attempt, ledger);
      sql(`INSERT INTO application_sends (
          application_id, send_no, call_key, attempt, job_id, sent_at,
          recorded_at, capture, sent_by, company, title, listing_url,
          fit_score, fit_short, fit_summary, fit_scored_at, fit_scorer_version,
          posted_at, found_on, sent_to,
          resume_level, resume_file_name, resume_sha256, resume_basis
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        row.id,
        sendNo,
        callKey,
        attempt,
        row.job_id,
        row.submitted_at,
        now,
        capture,
        sentBy(sql, sent),
        row.company,
        row.title,
        row.url,
        fit?.score ?? null,
        fit?.short ?? null,
        fit?.summary ?? null,
        fit?.scoredAt ?? null,
        fit ? scorerVersionOf(sql, fit) : null,
        // A date after the send is a later repost, not this posting's age.
        row.posted_at > 0 && row.posted_at <= row.submitted_at
          ? row.posted_at
          : null,
        row.source_label,
        sentTo,
        resume?.level ?? null,
        resume?.fileName ?? null,
        resume?.sha256 ?? null,
        resume?.basis ?? null,
      );
    }
    sql(`INSERT INTO application_standing_sends
        (application_id, send_no, attempt, sent_at, outcome_id)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (application_id) DO UPDATE SET
        send_no = excluded.send_no, attempt = excluded.attempt,
        sent_at = excluded.sent_at, outcome_id = excluded.outcome_id`).run(
      row.id,
      sendNo,
      row.attempt,
      row.submitted_at,
      row.submission_outcome_id,
    );
    return !recorded;
  });
}

/**
 * Called as a send is recorded as confirmed. A failure here never undoes
 * that: the send stands, and `ensureSendRecords` writes its record later.
 */
export function recordSendAtConfirmation(
  store: JobStore,
  applicationId: number,
): void {
  try {
    recordApplicationSend(store, applicationId, "send");
  } catch (error) {
    console.error(
      `[send records] application ${applicationId} was sent but its record was not written`,
      error,
    );
  }
}

/**
 * Gives every sent application whose send is not named yet its record, with
 * what the store can still tie to the moment it was sent: the sends made
 * before records were kept, and any send recorded by a path that bypassed
 * the send projection (a startup repair, an import). One that fails is left
 * for the next pass. Returns how many records were written.
 */
export function ensureSendRecords(store: JobStore, now = Date.now()): number {
  const missing = store
    .sql(
      `SELECT a.id FROM applications a
      WHERE a.state = 'submitted' AND a.submitted_at IS NOT NULL
        AND NOT ${HAS_STANDING_SEND}`,
    )
    .all() as { id: number }[];
  if (!missing.length) return 0;
  const ledger = readLedger(store.sql);
  return store.transaction(() => {
    let written = 0;
    for (const { id } of missing) {
      try {
        written += Number(
          recordApplicationSend(store, id, "backfill", now, ledger),
        );
      } catch (error) {
        console.error(
          `[send records] application ${id} could not be recorded`,
          error,
        );
      }
    }
    return written;
  });
}
