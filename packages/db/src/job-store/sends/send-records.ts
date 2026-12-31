import {
  isOwnSendReportKey,
  resumeLevelValues,
  type ResumeLevel,
} from "@nestor/contracts";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { STANDING_SEND_OF_ROW } from "./send-identity";
import {
  effectiveLedgerOutcomes,
  effectiveSubmittedLedgerOutcomes,
} from "./sent-postings";
import type { Statements } from "../shared/statements";
import type { JobStore } from "../shared/store";

/**
 * What was true when an application was sent, kept apart from the rows that
 * keep changing afterwards: the job's score, its listing, its resume.
 *
 * One row per send of an application, numbered in the order they were
 * recorded and written once. The triggers refuse every later write, whatever
 * the statement's own conflict clause says, so a rescore, a rewritten
 * resume, a changed listing or a cleanup leaves the row as it was. There is
 * no foreign key on purpose: the row outlives its job. A NULL fact was not
 * known when the row was written and is never filled in later.
 *
 * `application_standing_sends` names the send each sent application has now
 * (see `STANDING_SEND_OF_ROW`). A send the application no longer has (a
 * report the person took back, an earlier attempt that was sent again) keeps
 * its row and is no longer the one named.
 */
export const SEND_RECORDS_SCHEMA = `
CREATE TABLE IF NOT EXISTS application_sends (
  application_id INTEGER NOT NULL,
  -- The application's first recorded send is 1, its next 2.
  send_no INTEGER NOT NULL,
  -- The send call it was made through: Apply's press, or the person's in the
  -- app's window. That call is this send however often it is confirmed.
  -- NULL for a send the person reported having made themselves, and for a
  -- row marked sent with nothing that names a call.
  call_key TEXT,
  -- The Apply attempt the send belongs to.
  attempt INTEGER NOT NULL,
  -- The job it was under when recorded. A merge can move the application
  -- since, so reads follow application_id to where it is now.
  job_id INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  -- 'send': written as the send was recorded. 'backfill': written later.
  capture TEXT NOT NULL CHECK (capture IN ('send', 'backfill')),
  -- Who pressed Send: the app, or the person themselves.
  sent_by TEXT CHECK (sent_by IN ('app', 'person')),
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  listing_url TEXT NOT NULL,
  fit_score INTEGER,
  fit_short TEXT,
  fit_summary TEXT,
  fit_scored_at INTEGER,
  fit_scorer_version INTEGER,
  posted_at INTEGER,
  found_on TEXT NOT NULL,
  sent_to TEXT,
  resume_level TEXT CHECK (resume_level IN ('original', 'light', 'tailored', 'aggressive')),
  resume_file_name TEXT,
  resume_sha256 TEXT,
  -- 'send_ledger': the file the send ledger bound to the press. 'prepared':
  -- the file on the form prepared for it, where the ledger holds no press
  -- (the person sent it themselves).
  resume_basis TEXT CHECK (resume_basis IN ('send_ledger', 'prepared')),
  PRIMARY KEY (application_id, send_no)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS application_sends_first_write
BEFORE INSERT ON application_sends
WHEN EXISTS (
  SELECT 1 FROM application_sends
  WHERE application_id = NEW.application_id AND send_no = NEW.send_no
) BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS application_sends_no_update
BEFORE UPDATE ON application_sends
BEGIN SELECT RAISE(ABORT, 'A send record is written once and never changes.'); END;
CREATE TRIGGER IF NOT EXISTS application_sends_no_delete
BEFORE DELETE ON application_sends
BEGIN SELECT RAISE(ABORT, 'A send record is kept: it is never deleted.'); END;

-- The send each sent application has now, with the facts of its row this
-- was read from: its attempt, when it was sent and its receipt.
CREATE TABLE IF NOT EXISTS application_standing_sends (
  application_id INTEGER PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  send_no INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  outcome_id TEXT
);
`;

type SendRecordCapture = "send" | "backfill";

type SentRow = {
  id: number;
  job_id: number;
  attempt: number;
  submitted_at: number;
  submission_outcome_id: string | null;
  submission_outcome_json: string | null;
  company: string;
  title: string;
  url: string;
  posted_at: number;
  source_label: string;
  fit_json: string | null;
};

/** The few receipt fields a record reads; older receipts need not parse whole. */
interface Receipt {
  id: string | null;
  outcome: string | null;
  resultId: string | null;
  idempotencyKey: string | null;
  preflightId: string | null;
  applicationRecordId: string | null;
  /** Each evidence entry's page origin, oldest first. */
  origins: string[];
  confirmedByPerson: boolean;
}

interface Press {
  origin: string | null;
  sha256: string | null;
}

/**
 * What writing records reads from the send ledger. One reader serves a whole
 * pass, so a pass over many applications reads a table it needs whole once
 * instead of once per application.
 */
interface LedgerRead {
  /**
   * Whether the ledger holds the send a receipt names: that receipt itself,
   * or a send call under its key that went out or may have.
   */
  holds(receipt: Receipt): boolean;
  /** Every press the ledger holds for an application, whatever came of it. */
  presses(applicationId: number): Press[];
  /** The one confirmed press the ledger holds for an application, if exactly one. */
  confirmation(row: SentRow): Receipt | null;
}

interface Artifact {
  attempt: number;
  sha256: string | null;
  fileName: string | null;
  docxSha256: string | null;
  docxFileName: string | null;
  level: string | null;
  source: string | null;
}

interface StoredFit {
  raw: Record<string, unknown>;
  score: number;
  short: string | null;
  summary: string | null;
  scoredAt: number;
  scorerVersion: number | null;
}

interface ResumeFact {
  level: ResumeLevel | null;
  fileName: string | null;
  sha256: string;
  basis: "send_ledger" | "prepared";
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const digest = (value: unknown): string | null => {
  const hex = text(value)?.toLowerCase();
  return hex && /^[a-f0-9]{64}$/u.test(hex) ? hex : null;
};

function parseObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readReceipt(raw: string | null): Receipt | null {
  const value = parseObject(raw);
  if (!value) return null;
  const evidence = Array.isArray(value.evidence)
    ? (value.evidence as unknown[]).filter(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry) && typeof entry === "object",
      )
    : [];
  return {
    id: text(value.id),
    outcome: text(value.outcome),
    resultId: text(value.resultId),
    idempotencyKey: text(value.idempotencyKey),
    preflightId: text(value.preflightId),
    applicationRecordId: text(value.applicationRecordId),
    origins: evidence.flatMap((entry) => {
      const destination = entry.destination as
        | Record<string, unknown>
        | undefined;
      const origin = text(destination?.origin);
      return origin ? [origin] : [];
    }),
    confirmedByPerson: evidence.some(
      (entry) => entry.kind === "operator_confirmation",
    ),
  };
}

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

function readFit(raw: string | null): StoredFit | null {
  const value = parseObject(raw);
  if (!value || typeof value.score !== "number") return null;
  const scoredAt = Date.parse(text(value.scoredAt) ?? "");
  if (!Number.isFinite(scoredAt)) return null;
  const summary = text(value.summary);
  return {
    raw: value,
    score: value.score,
    // As the job row keeps it: only beside its own summary.
    short: summary ? text(value.short) : null,
    summary,
    scoredAt,
    scorerVersion:
      typeof value.scorerVersion === "number" &&
      Number.isSafeInteger(value.scorerVersion)
        ? value.scorerVersion
        : null,
  };
}

/**
 * The fit judgment in effect at `at`. The saved judgment when it was made by
 * then; otherwise the one a recorded re-score replaced, found by following
 * each re-score back from the saved judgment. A break in that chain (a
 * re-score from before they were recorded) means it is not known.
 */
function fitAsOf(
  sql: Statements,
  jobId: number,
  currentJson: string | null,
  at: number,
): StoredFit | null {
  let fit = readFit(currentJson);
  if (!fit || fit.scoredAt <= at) return fit;
  const history = (
    sql(
      "SELECT before_json, after_json FROM job_fit_history WHERE job_id = ? ORDER BY id DESC",
    ).all(jobId) as { before_json: string; after_json: string }[]
  ).map((row) => ({
    before: row.before_json,
    after: parseObject(row.after_json),
    used: false,
  }));
  while (fit && fit.scoredAt > at) {
    const later = fit.raw;
    const replaced = history.find(
      (entry) => !entry.used && isDeepStrictEqual(entry.after, later),
    );
    if (!replaced) return null;
    replaced.used = true;
    fit = readFit(replaced.before);
  }
  return fit;
}

/**
 * The rubric version behind a judgment. One saved before the version was
 * kept with it is known only when it was made under the fit context still in
 * force, whose version the store holds beside that context's fingerprint.
 */
function scorerVersionOf(sql: Statements, fit: StoredFit): number | null {
  if (fit.scorerVersion !== null) return fit.scorerVersion;
  const context = text(fit.raw.contextFingerprint);
  if (!context) return null;
  const current = sql(
    "SELECT scoring_fingerprint FROM fit_context WHERE id = 1 AND fingerprint = ?",
  ).get(context);
  const version = Number(
    /:(\d+)$/u.exec(text(current?.scoring_fingerprint) ?? "")?.[1],
  );
  return Number.isSafeInteger(version) && version > 0 ? version : null;
}

function readArtifacts(sql: Statements, applicationId: number): Artifact[] {
  const columns = `attempt,
    json_extract(resume_artifact_json, '$.sha256') AS sha256,
    json_extract(resume_artifact_json, '$.fileName') AS file_name,
    json_extract(resume_artifact_json, '$.docx.sha256') AS docx_sha256,
    json_extract(resume_artifact_json, '$.docx.fileName') AS docx_file_name,
    json_extract(resume_artifact_json, '$.level') AS level,
    json_extract(resume_artifact_json, '$.source') AS source`;
  return (
    sql(`SELECT ${columns} FROM application_details
      WHERE application_id = ? AND json_valid(resume_artifact_json)
      UNION ALL
      SELECT ${columns} FROM application_resume_archive
      WHERE application_id = ? AND json_valid(resume_artifact_json)`).all(
      applicationId,
      applicationId,
    ) as Record<string, unknown>[]
  ).map((row) => ({
    attempt: Number(row.attempt),
    sha256: digest(row.sha256),
    fileName: text(row.file_name),
    docxSha256: digest(row.docx_sha256),
    docxFileName: text(row.docx_file_name),
    level: text(row.level),
    source: text(row.source),
  }));
}

/** The press a receipt confirms: its page and the file bound to it. */
function readPress(
  sql: Statements,
  applicationId: number,
  receipt: Receipt,
): Press | null {
  if (!receipt.preflightId) return null;
  const row = sql(`SELECT json_extract(value, '$.origin') AS origin,
      json_extract(value, '$.resumeSha256') AS sha256,
      json_extract(value, '$.applicationRecordId') AS owner
    FROM send_preflights WHERE id = ? AND json_valid(value)`).get(
    receipt.preflightId,
  );
  if (!row || row.owner !== `application_${applicationId}`) return null;
  return { origin: text(row.origin), sha256: digest(row.sha256) };
}

/**
 * A job's sends read alone read every send key again each time. Past this
 * many jobs, one read of the whole ledger is the cheaper way to the rest.
 */
const JOBS_READ_ALONE = 12;

function readLedger(sql: Statements): LedgerRead {
  let presses: Map<string, Press[]> | null = null;
  let jobsRead = 0;
  return {
    holds(receipt) {
      if (
        receipt.id &&
        sql("SELECT 1 FROM send_outcomes WHERE id = ?").get(receipt.id)
      )
        return true;
      if (!receipt.idempotencyKey) return false;
      const call = sql(`SELECT json_extract(value, '$.outcome') AS outcome
        FROM send_keys WHERE idempotency_key = ? AND json_valid(value)`).get(
        receipt.idempotencyKey,
      );
      return (
        call?.outcome === "submitted" || call?.outcome === "outcome_uncertain"
      );
    },
    presses(applicationId) {
      if (!presses) {
        presses = new Map();
        // The table has no index by application, so one read serves them all.
        for (const row of sql(`SELECT json_extract(value, '$.applicationRecordId') AS owner,
            json_extract(value, '$.origin') AS origin,
            json_extract(value, '$.resumeSha256') AS sha256
          FROM send_preflights WHERE json_valid(value)`).all()) {
          const owner = text(row.owner);
          if (!owner) continue;
          const press = {
            origin: text(row.origin),
            sha256: digest(row.sha256),
          };
          const held = presses.get(owner);
          if (held) held.push(press);
          else presses.set(owner, [press]);
        }
      }
      return presses.get(`application_${applicationId}`) ?? [];
    },
    confirmation(row) {
      // Read whole once, the ledger answers every later job from memory.
      jobsRead += 1;
      if (jobsRead === JOBS_READ_ALONE + 1) effectiveLedgerOutcomes(sql);
      const own = effectiveSubmittedLedgerOutcomes(sql, row.job_id)
        .map((entry) => readReceipt(entry.value))
        .filter(
          (receipt): receipt is Receipt =>
            receipt?.applicationRecordId === `application_${row.id}`,
        );
      return own.length === 1 ? own[0]! : null;
    },
  };
}

/**
 * The form an attempt had prepared by `at`: only a form whose preparation
 * time is on record counts, so a later preparation is never taken for what
 * an earlier send carried.
 */
function preparedBy(
  sql: Statements,
  applicationId: number,
  attempt: number,
  at: number,
): { origin: string | null } | null {
  const row =
    sql(`SELECT json_extract(review_json, '$.preparedAt') AS prepared_at,
      json_extract(review_json, '$.pageUrl') AS page_url
    FROM application_details
    WHERE application_id = ? AND attempt = ? AND json_valid(review_json)`).get(
      applicationId,
      attempt,
    );
  const preparedAt = Date.parse(text(row?.prepared_at) ?? "");
  if (!row || !Number.isFinite(preparedAt) || preparedAt > at) return null;
  const page = URL.parse(text(row.page_url) ?? "");
  return { origin: page ? page.origin : null };
}

function resumeLevel(artifact: Artifact): ResumeLevel | null {
  const level = resumeLevelValues.find((value) => value === artifact.level);
  // An uploaded original is Original whether or not its level was kept.
  return level ?? (artifact.source === "original_upload" ? "original" : null);
}

function describeResume(
  sql: Statements,
  row: SentRow,
  artifacts: readonly Artifact[],
  sha256: string,
  attempt: number,
  basis: ResumeFact["basis"],
): ResumeFact {
  const carrying = artifacts
    .filter(
      (artifact) =>
        artifact.sha256 === sha256 || artifact.docxSha256 === sha256,
    )
    // The sending attempt's own artifact first, then the nearest earlier one.
    .sort(
      (a, b) =>
        Number(b.attempt === attempt) - Number(a.attempt === attempt) ||
        b.attempt - a.attempt,
    )[0];
  if (carrying)
    return {
      level: resumeLevel(carrying),
      fileName:
        carrying.sha256 === sha256 ? carrying.fileName : carrying.docxFileName,
      sha256,
      basis,
    };
  const asset = sql(
    "SELECT path FROM resume_pdf_assets WHERE job_id = ? AND sha256 = ? COLLATE NOCASE LIMIT 1",
  ).get(row.job_id, sha256);
  const stored = text(asset?.path);
  return {
    level: null,
    fileName: stored ? path.basename(stored.replaceAll("\\", "/")) : null,
    sha256,
    basis,
  };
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
