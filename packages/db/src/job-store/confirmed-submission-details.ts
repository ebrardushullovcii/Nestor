import {
  ApplicationAttemptProgressSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  type ApplicationResumeArtifact,
  type ApplicationReviewCard,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  sanitizeDurableMailboxEvidence,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import type { JobStore } from "./job-store";
import { extractAuthoritativeSendUrl } from "./found-jobs";

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw || isVerificationMailboxUrl(raw)) return null;
  const cleaned = sanitizeRecordedUrl(raw);
  if (!cleaned) return null;
  const parsed = URL.parse(cleaned);
  return parsed && ["http:", "https:"].includes(parsed.protocol)
    ? cleaned
    : null;
}

/**
 * Guarantees `application_details` (`execution_json` and `review_json`) is
 * durably populated whenever a confirmed submission settles — including when
 * the worker was manually stopped, aborted, or recovered from the send ledger
 * before `saveWork` ran. Never overwrites already-saved richer details, and
 * never fabricates answers for external-browser operator confirmations.
 */
export function ensureConfirmedSubmissionDetails(input: {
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

  const prefix = `application_${applicationId}_attempt_`;
  const parsedAttempt = receipt.resultId.startsWith(prefix)
    ? Number(receipt.resultId.slice(prefix.length))
    : Number.NaN;
  const targetAttempt =
    Number.isSafeInteger(parsedAttempt) && parsedAttempt >= 0
      ? parsedAttempt
      : fallbackAttempt;

  const existing = sql(
    `SELECT attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest
     FROM application_details WHERE application_id = ?`,
  ).get(applicationId) as
    | {
        attempt: number;
        resume_artifact_json: string;
        execution_json: string | null;
        review_json: string | null;
        authority_envelope_id: string | null;
        profile_digest: string;
      }
    | undefined;

  const progressRow = sql(
    `SELECT progress_json FROM application_attempt_progress
     WHERE application_id = ? AND attempt = ?`,
  ).get(applicationId, targetAttempt) as { progress_json: string } | undefined;
  const parsedProgress = progressRow
    ? (() => {
        try {
          const parsed = ApplicationAttemptProgressSchema.safeParse(
            JSON.parse(progressRow.progress_json),
          );
          return parsed.success ? parsed.data : null;
        } catch {
          return null;
        }
      })()
    : null;

  if (
    existing &&
    existing.attempt === targetAttempt &&
    existing.execution_json !== null &&
    existing.review_json !== null
  ) {
    // Refresh usage totals if turns ran between immediate confirmation
    // persistence and manual Stop / interruption.
    if (parsedProgress?.usage && parsedProgress.usage.calls > 0) {
      try {
        const parsedExec = ApplyExecutionResultSchema.parse(
          JSON.parse(existing.execution_json),
        );
        const isEarlyConfirmation =
          parsedExec.checkpoints.length === 1 &&
          parsedExec.checkpoints[0]?.id === `checkpoint_${jobId}_confirmed`;
        if (
          isEarlyConfirmation &&
          (parsedExec.applyUsageTotals?.calls ?? 0) < parsedProgress.usage.calls
        ) {
          const updatedExec = ApplyExecutionResultSchema.parse({
            ...parsedExec,
            applyUsageTotals: {
              ...parsedProgress.usage,
              preparationAttempts:
                parsedExec.applyUsageTotals?.preparationAttempts ??
                Math.max(1, targetAttempt),
            },
          });
          sql(
            "UPDATE application_details SET execution_json = ? WHERE application_id = ? AND attempt = ?",
          ).run(JSON.stringify(updatedExec), applicationId, targetAttempt);
        }
      } catch {
        // Leave existing execution_json intact if parsing fails.
      }
    }
    return;
  }

  const archivedResume =
    !existing || existing.attempt !== targetAttempt
      ? getResumeArtifact(applicationId, targetAttempt)
      : null;
  if (
    existing &&
    existing.attempt !== targetAttempt &&
    existing.execution_json !== null &&
    existing.review_json !== null
  ) {
    return;
  }
  const preserveExistingAttempt = Boolean(
    existing &&
    existing.attempt !== targetAttempt &&
    (existing.execution_json !== null ||
      existing.review_json !== null ||
      !archivedResume),
  );
  const resumeArtifactJson =
    existing && (existing.attempt === targetAttempt || preserveExistingAttempt)
      ? existing.resume_artifact_json
      : archivedResume
        ? JSON.stringify(archivedResume)
        : existing?.resume_artifact_json;
  if (!resumeArtifactJson) return;
  const detailAttempt = preserveExistingAttempt
    ? existing!.attempt
    : targetAttempt;
  const profileDigest = existing?.profile_digest ?? "";
  const authorityEnvelopeId =
    existing?.authority_envelope_id ?? receipt.authorityEnvelopeId ?? null;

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

  const isInvalidatedUpload = (candidate: {
    origin?: string | undefined;
    pageUrl?: string | undefined;
    fileName: string;
    field: string;
  }): boolean => {
    const invalidated = parsedProgress?.invalidatedUploadReceipts ?? [];
    if (!invalidated.length) return false;
    const normalizedFile = candidate.fileName.trim().toLowerCase();
    const normalizedField = candidate.field.trim().toLowerCase();
    const candidatePageUrl = candidate.pageUrl ?? parsedProgress?.pageUrl;
    const candidateOrigin =
      candidate.origin ??
      (candidatePageUrl ? URL.parse(candidatePageUrl)?.origin : undefined);
    return invalidated.some((entry) => {
      if (entry.fileName.trim().toLowerCase() !== normalizedFile) {
        return false;
      }
      if (candidateOrigin && entry.origin !== candidateOrigin) {
        return false;
      }
      if (entry.field && entry.field.trim().toLowerCase() !== normalizedField) {
        return false;
      }
      if (entry.pageUrl && candidatePageUrl) {
        const entryUrl = URL.parse(entry.pageUrl);
        const candUrl = URL.parse(candidatePageUrl);
        if (entryUrl && candUrl && entryUrl.origin !== candUrl.origin) {
          return false;
        }
      }
      return true;
    });
  };

  const progressAttachments = (): ApplicationReviewCard["attachments"] => {
    const fromReceipts = (parsedProgress?.uploadReceipts ?? [])
      .filter((entry) => !isInvalidatedUpload(entry))
      .map((entry) => ({
        ...(entry.fieldKey ? { fieldKey: entry.fieldKey } : {}),
        ...(entry.documentId ? { documentId: entry.documentId } : {}),
        label: entry.label.trim() || "Attachment",
        fileName: entry.fileName.trim() || "attachment",
        field: entry.field.trim() || "Attachment",
        ...(entry.savedSha256 ? { savedSha256: entry.savedSha256 } : {}),
      }));
    if (fromReceipts.length > 0) return fromReceipts;
    return (parsedProgress?.uploadedFiles ?? [])
      .filter((entry) => !isInvalidatedUpload(entry))
      .map((entry) => ({
        ...(entry.documentId ? { documentId: entry.documentId } : {}),
        label: entry.field.trim() || "Attachment",
        fileName: entry.fileName.trim() || "attachment",
        field: entry.field.trim() || "Attachment",
      }));
  };

  let reviewJson = existing?.review_json ?? null;
  let builtReviewCard: ApplicationReviewCard | null = null;
  if (reviewJson === null) {
    const sendSnapshot = parsedProgress?.sends?.find(
      (entry) => entry.sendCallId === receipt.idempotencyKey,
    );
    const isOperatorConfirmation = receipt.evidence.some(
      (entry) => entry.kind === "operator_confirmation",
    );
    if (sendSnapshot?.review) {
      const snapshotReview = sendSnapshot.review;
      const attachments =
        snapshotReview.attachments.length > 0
          ? snapshotReview.attachments
          : progressAttachments();
      builtReviewCard = ApplicationReviewCardSchema.parse({
        ...snapshotReview,
        attachments,
      });
    } else if (!isOperatorConfirmation) {
      const dedupedAnswers = new Map<string, string>();
      for (const entry of parsedProgress?.filledValues ?? []) {
        const field = entry.field.trim();
        const value = entry.value.trim();
        if (field && value) dedupedAnswers.set(field, value);
      }
      builtReviewCard = ApplicationReviewCardSchema.parse({
        siteLabel: job?.company?.trim() || "Employer",
        pageUrl: fallbackUrl,
        answers: [...dedupedAnswers.entries()].map(([question, answer]) => ({
          question,
          answer,
          source: "recorded before submission",
          written: false,
          groundedIn: [],
        })),
        attachments: progressAttachments(),
        letter: null,
        waitingOnYou: [],
        preparedAt: submittedAt,
      });
    }
    if (builtReviewCard) {
      reviewJson = JSON.stringify(builtReviewCard);
    }
  }

  let executionJson = existing?.execution_json ?? null;
  if (executionJson === null) {
    const parsedExistingReviewUrl = (() => {
      if (builtReviewCard?.pageUrl) return builtReviewCard.pageUrl;
      if (!reviewJson) return null;
      try {
        return safeHttpUrl(
          ApplicationReviewCardSchema.parse(JSON.parse(reviewJson)).pageUrl,
        );
      } catch {
        return null;
      }
    })();
    const replayLastUrl = parsedExistingReviewUrl ?? fallbackUrl;
    const execution = ApplyExecutionResultSchema.parse({
      state: "submitted",
      summary,
      detail: summary,
      submittedAt,
      outcome: "submitted",
      checkpoints: [
        {
          id: `checkpoint_${jobId}_confirmed`,
          at: submittedAt,
          label: "Application submitted",
          detail: summary,
          state: "submitted",
          visualEvidence: [],
        },
      ],
      questions: [],
      blocker: null,
      listingSignalEvidence: null,
      consentDecisions: [],
      replay: {
        sourceInstructionArtifactId: null,
        sourceDebugEvidenceRefIds: [],
        lastUrl: replayLastUrl,
        checkpointUrls: replayLastUrl ? [replayLastUrl] : [],
      },
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
      nextActionLabel: null,
      ...(parsedProgress?.usage && parsedProgress.usage.calls > 0
        ? {
            applyUsageTotals: {
              ...parsedProgress.usage,
              preparationAttempts: Math.max(1, targetAttempt),
            },
          }
        : {}),
    });
    executionJson = JSON.stringify(execution);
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
