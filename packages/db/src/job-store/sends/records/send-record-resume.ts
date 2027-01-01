import { resumeLevelValues, type ResumeLevel } from "@nestor/contracts";
import path from "node:path";
import type { Statements } from "../../shared/statements";
import {
  type SentRow,
  type Artifact,
  type ResumeFact,
  text,
} from "./send-record-data";

/**
 * The form an attempt had prepared by `at`: only a form whose preparation
 * time is on record counts, so a later preparation is never taken for what
 * an earlier send carried.
 */
export function preparedBy(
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

export function describeResume(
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
