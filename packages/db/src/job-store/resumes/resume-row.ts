import {
  type ResumeFailure,
  ResumeFailureSchema,
  type ResumeStatus,
  type ResumePostingResult,
  legacyResumePostingResult,
  type StoredResume,
} from "@nestor/contracts";
import type { Statements } from "../shared/statements";
import { rebaseResumePdfPath } from "../documents/document-paths";
import { parseStoredResumeDraft } from "../documents/resume-source-refs";
import type { ResumeRow, PreviousResume } from "./resume-store-types";

export const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

export const VERIFIED_LISTING_JSON = JSON.stringify({ verifiedListing: true });

function parsePostingResultColumn(json: string | null): unknown {
  if (json === null) return null;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

/** Only pre-migration rows use the old format. New writer errors stay
 * errors even if they happen to quote the reader's message verbatim. */
export function readResumePostingResult(
  json: string | null,
  error: string | null,
): ResumePostingResult | undefined {
  if (json === null)
    return error ? legacyResumePostingResult(error) : undefined;
  const parsed = parsePostingResultColumn(json);
  if (
    parsed &&
    typeof parsed === "object" &&
    "category" in parsed &&
    typeof (parsed as { category?: unknown }).category === "string"
  ) {
    return parsed as ResumePostingResult;
  }
  return undefined;
}

/** Structured failure metadata recorded at the moment verification or writing stopped. */
export function readResumeFailure(
  json: string | null,
): ResumeFailure | undefined {
  const parsed = parsePostingResultColumn(json);
  if (!parsed || typeof parsed !== "object" || !("failure" in parsed))
    return undefined;
  const result = ResumeFailureSchema.safeParse(
    (parsed as { failure?: unknown }).failure,
  );
  return result.success ? result.data : undefined;
}

/** True when Stage 1 posting verification already succeeded for this queued/in-flight/failed write. */
export function hasVerifiedListingMarker(json: string | null): boolean {
  const parsed = parsePostingResultColumn(json);
  if (!parsed || typeof parsed !== "object") return false;
  const record = parsed as {
    verifiedListing?: unknown;
    failure?: { stage?: unknown; verifiedListing?: unknown } | null;
  };
  return (
    record.verifiedListing === true ||
    record.failure?.stage === "write" ||
    record.failure?.verifiedListing === true
  );
}

// Older transient reads were saved with the writer's prefix. Only the
// stored read flag identifies them, even when the reason quotes a verdict.
const legacyWriterPrefix = "The resume could not be written: ";

export function resumeStatusDetail(
  row: Pick<
    ResumeRow,
    | "state"
    | "error"
    | "updated_at"
    | "recoverable_read"
    | "posting_result_json"
  >,
): Pick<
  ResumeStatus,
  "failedAt" | "error" | "recoverableRead" | "postingResult" | "failure"
> {
  if (row.state !== "failed") return { error: row.error };
  const failedAt = new Date(row.updated_at).toISOString();
  const failure = readResumeFailure(row.posting_result_json);
  if (row.recoverable_read === 1) {
    const reason = row.error?.startsWith(legacyWriterPrefix)
      ? row.error.slice(legacyWriterPrefix.length)
      : row.error;
    return {
      failedAt,
      recoverableRead: true,
      error: reason?.trim() || "The posting could not be verified.",
      ...(failure ? { failure } : {}),
    };
  }
  const postingResult = readResumePostingResult(
    row.posting_result_json,
    row.error,
  );
  return {
    failedAt,
    error: row.error,
    ...(postingResult ? { postingResult } : {}),
    ...(!postingResult && failure ? { failure } : {}),
  };
}

export function toStoredResume(
  sql: Statements,
  row: ResumeRow,
  dataDir: string | null,
): StoredResume {
  const previous = row.previous_json
    ? (JSON.parse(row.previous_json) as PreviousResume)
    : null;
  return {
    jobId: row.job_id,
    level: row.level,
    state: row.state,
    approvedAt: iso(row.approved_at),
    ...resumeStatusDetail(row),
    draft: row.draft_json ? parseStoredResumeDraft(sql, row.draft_json) : null,
    updatedAt: new Date(row.updated_at).toISOString(),
    previousLevel: previous?.level ?? null,
    levelChangeId: previous?.changeId ?? null,
    pdfPath: row.pdf_path
      ? rebaseResumePdfPath(row.pdf_path, dataDir, { sha256: row.pdf_sha256 })
      : null,
    pdfSha256: row.pdf_sha256,
  };
}
