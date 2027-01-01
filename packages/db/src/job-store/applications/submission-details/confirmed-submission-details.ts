import {
  refreshConfirmedExecution,
  refreshConfirmedReview,
} from "./refresh-confirmed-details";
import { buildConfirmedReview } from "./confirmed-review-card";
import { buildConfirmedExecution } from "./confirmed-execution";
import { confirmedAttemptArtifact } from "./confirmed-attempt-artifact";
import type { ExistingApplicationDetails } from "./confirmed-detail-types";
import {
  type ApplicationResumeArtifact,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { sanitizeDurableMailboxEvidence } from "@nestor/core/run-trace";
import { profileDataDirectory } from "../../documents/profile-folder";
import { recordSendAtConfirmation } from "../../sends/records/send-records";
import type { JobStore } from "../../shared/store";
import { extractAuthoritativeSendUrl } from "../../postings/recorded-urls";
import { getResumeArtifactFromStore } from "../history/resume-artifact-reads";

import { recordAppliedRequisitionUrlFromStore } from "../submissions/submitted-posting-url";
import { loadCumulativeProgressUsage } from "../submissions/submission-usage";
import { safeHttpUrl } from "../preparation/upload-invalidation";

/**
 * Guarantees `application_details` (`execution_json` and `review_json`) is
 * durably populated whenever a confirmed submission settles — including when
 * the worker was manually stopped, aborted, or recovered from the send ledger
 * before `saveWork` ran. Never overwrites already-saved richer details, never
 * resurrects attempt-wide uploads onto an empty send snapshot, and never
 * fabricates answers for external-browser operator confirmations.
 */
function ensureConfirmedSubmissionDetails(input: {
  sql: JobStore["sql"];
  getResumeArtifact: (
    applicationId: number,
    attempt?: number,
  ) => ApplicationResumeArtifact | null;
  jobId: number;
  applicationId: number;
  fallbackAttempt: number;
  receipt: SubmissionOutcomeRecord;
}): void {
  const {
    sql,
    getResumeArtifact,
    jobId,
    applicationId,
    fallbackAttempt,
    receipt,
  } = input;
  if (receipt.outcome !== "submitted") return;

  const parsedAttempt = parseReceiptAttempt(applicationId, receipt.resultId);
  const targetAttempt = parsedAttempt ?? fallbackAttempt;

  const existing = sql(
    `SELECT attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest
     FROM application_details WHERE application_id = ?`,
  ).get(applicationId) as ExistingApplicationDetails | undefined;
  const {
    totals: cumulativeUsage,
    attemptCount: usageAttemptCount,
    targetProgress: parsedProgress,
  } = loadCumulativeProgressUsage(sql, applicationId, targetAttempt);

  if (
    existing &&
    existing.attempt === targetAttempt &&
    existing.execution_json !== null &&
    existing.review_json !== null
  ) {
    const wasNotSubmitted = refreshConfirmedExecution({
      sql,
      existing: { ...existing, execution_json: existing.execution_json },
      receipt,
      jobId,
      applicationId,
      targetAttempt,
      cumulativeUsage,
      usageAttemptCount,
    });
    refreshConfirmedReview({
      sql,
      existing: { ...existing, review_json: existing.review_json },
      receipt,
      applicationId,
      targetAttempt,
      parsedProgress,
      wasNotSubmitted,
    });
    return;
  }

  const artifact = confirmedAttemptArtifact({
    existing,
    targetAttempt,
    applicationId,
    sql,
    getResumeArtifact,
    receipt,
  });
  if (!artifact) return;
  const {
    replacingNonSubmittedAttempt,
    resumeArtifactJson,
    detailAttempt,
    profileDigest,
    authorityEnvelopeId,
  } = artifact;
  const job = sql("SELECT company, url, apply_url FROM jobs WHERE id = ?").get(
    jobId,
  ) as { company: string; url: string; apply_url: string | null } | undefined;
  const submittedAt = receipt.verifiedAt ?? receipt.attemptedAt;
  const rawEvidence =
    receipt.evidence.map((entry) => entry.summary.trim()).find(Boolean) ??
    receipt.browserAction?.detail?.trim() ??
    "Application submitted.";
  const summary =
    sanitizeDurableMailboxEvidence(rawEvidence).trim() ||
    "Application submitted.";
  const receiptUrl = safeHttpUrl(
    extractAuthoritativeSendUrl({ outcomeJson: JSON.stringify(receipt) }),
  );
  const fallbackUrl =
    safeHttpUrl(parsedProgress?.pageUrl) ??
    receiptUrl ??
    safeHttpUrl(job?.apply_url) ??
    safeHttpUrl(job?.url);

  const { reviewJson, builtReviewCard } = buildConfirmedReview({
    existing,
    replacingNonSubmittedAttempt,
    parsedProgress,
    receipt,
    job,
    submittedAt,
    fallbackUrl,
  });
  const { executionJson, upgradedExistingExecution } = buildConfirmedExecution({
    existing,
    replacingNonSubmittedAttempt,
    cumulativeUsage,
    usageAttemptCount,
    targetAttempt,
    jobId,
    submittedAt,
    fallbackUrl,
    summary,
    reviewJson,
    builtReviewCard,
  });

  if (replacingNonSubmittedAttempt || upgradedExistingExecution) {
    sql(`INSERT INTO application_details
      (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET
      attempt = excluded.attempt,
      resume_artifact_json = excluded.resume_artifact_json,
      execution_json = excluded.execution_json,
      review_json = ${replacingNonSubmittedAttempt ? "excluded.review_json" : "COALESCE(application_details.review_json, excluded.review_json)"},
      authority_envelope_id = ${replacingNonSubmittedAttempt ? "excluded.authority_envelope_id" : "COALESCE(application_details.authority_envelope_id, excluded.authority_envelope_id)"}`).run(
      applicationId,
      detailAttempt,
      resumeArtifactJson,
      executionJson,
      reviewJson,
      authorityEnvelopeId,
      profileDigest,
    );
    return;
  }

  sql(`INSERT INTO application_details
    (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET
    attempt = excluded.attempt,
    resume_artifact_json = excluded.resume_artifact_json,
    execution_json = COALESCE(application_details.execution_json, excluded.execution_json),
    review_json = COALESCE(application_details.review_json, excluded.review_json),
    authority_envelope_id = COALESCE(application_details.authority_envelope_id, excluded.authority_envelope_id)`).run(
    applicationId,
    detailAttempt,
    resumeArtifactJson,
    executionJson,
    reviewJson,
    authorityEnvelopeId,
    profileDigest,
  );
}

/**
 * Shared atomic projection run whenever any path (direct submit, send-ledger
 * recovery, person resolution, or `resolveSubmissionOutcome` in `send-guards`)
 * settles an application to `submitted`.
 */
export function finalizeConfirmedSubmissionProjection(input: {
  store: JobStore;
  dataDir?: string | null;
  jobId: number;
  applicationId: number;
  fallbackAttempt: number;
  receipt: SubmissionOutcomeRecord;
  submittedAtMs: number;
}): void {
  const {
    store,
    jobId,
    applicationId,
    fallbackAttempt,
    receipt,
    submittedAtMs,
  } = input;
  if (receipt.outcome !== "submitted") return;
  const dataDir =
    input.dataDir !== undefined ? input.dataDir : profileDataDirectory(store);
  const { sql } = store;
  store.setStage([jobId], "applied");
  ensureConfirmedSubmissionDetails({
    sql,
    getResumeArtifact: (id, attempt) =>
      getResumeArtifactFromStore(sql, dataDir, id, attempt),
    jobId,
    applicationId,
    fallbackAttempt,
    receipt,
  });
  recordAppliedRequisitionUrlFromStore(sql, jobId, applicationId, receipt);
  persistSubmittedResumeAssetFromStore(
    sql,
    dataDir,
    jobId,
    applicationId,
    receipt.resultId,
    submittedAtMs,
  );
  // Last, so the record reads the sent attempt's own details and file.
  recordSendAtConfirmation(store, applicationId);
}

export function persistSubmittedResumeAssetFromStore(
  sql: JobStore["sql"],
  dataDir: string | null,
  jobId: number,
  applicationId: number,
  resultId: string,
  submittedAtMs: number,
): void {
  const attempt = parseReceiptAttempt(applicationId, resultId);
  if (attempt === null) return;
  let parsed: ApplicationResumeArtifact | null;
  try {
    parsed = getResumeArtifactFromStore(sql, dataDir, applicationId, attempt);
  } catch {
    return;
  }
  if (!parsed) return;
  const sha256 = parsed.sha256?.trim();
  const filePath = parsed.filePath.trim();
  if (!sha256 || !filePath) return;
  const resumeRow = sql("SELECT approved_at FROM resumes WHERE job_id = ?").get(
    jobId,
  ) as { approved_at: number | null } | undefined;
  const parsedApprovedAt = parsed.approvedAt
    ? Date.parse(parsed.approvedAt)
    : Number.NaN;
  const approvedAt = Number.isFinite(parsedApprovedAt)
    ? parsedApprovedAt
    : (resumeRow?.approved_at ?? submittedAtMs);
  sql(
    `INSERT OR IGNORE INTO resume_pdf_assets (job_id, path, approved_at, sha256)
     VALUES (?, ?, ?, ?)`,
  ).run(jobId, filePath, approvedAt, sha256);
}

export function parseReceiptAttempt(
  applicationId: number,
  resultId: string,
): number | null {
  const prefix = `application_${applicationId}_attempt_`;
  if (!resultId.startsWith(prefix)) return null;
  const parsed = Number(resultId.slice(prefix.length));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
