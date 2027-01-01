import type { Statements } from "../../shared/statements";
import {
  effectiveLedgerOutcomes,
  effectiveSubmittedLedgerOutcomes,
} from "../ledger/effective-ledger-outcomes";
import {
  type Receipt,
  type Press,
  type LedgerRead,
  type Artifact,
  text,
  digest,
  readReceipt,
} from "./send-record-data";

export function readArtifacts(
  sql: Statements,
  applicationId: number,
): Artifact[] {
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
export function readPress(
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

export function readLedger(sql: Statements): LedgerRead {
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
