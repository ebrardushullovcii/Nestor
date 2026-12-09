import {
  ApplicationAttemptProgressSchema,
  ApplicationResumeArtifactSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  normalizeEmployerKey,
  type ApplicationApplyUsageTotals,
  type ApplicationAttemptProgress,
  type ApplicationResumeArtifact,
  type ApplicationReviewCard,
  type ApplicationUploadInvalidation,
  type ApplyExecutionResult,
  type JobStage,
  type ModelUsageTotals,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  sanitizeDurableMailboxEvidence,
  sanitizeRecordedUrl,
  traceEvent,
} from "@nestor/core/run-trace";
import { profileDataDirectory, rebaseResumePdfPath } from "./document-paths";
import {
  employerApplyTarget,
  extractAuthoritativeSendUrl,
  isSpecificApplyUrl,
  normalizeUrl,
} from "./found-jobs";
import type { JobStore } from "./job-store";
import {
  ALWAYS_TERMINAL_FIT_OUTCOME,
  PARKED_NEEDS_YOU_APPLICATION,
} from "./fit";

const TRAILING_STEP_SEGMENTS = new Set([
  "apply",
  "application",
  "applymanually",
  "review",
  "submit",
  "form",
  "resume",
  "cv",
  "experience",
  "questions",
  "confirm",
]);

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw || isVerificationMailboxUrl(raw)) return null;
  const cleaned = sanitizeRecordedUrl(raw);
  if (!cleaned) return null;
  const parsed = URL.parse(cleaned);
  return parsed && ["http:", "https:"].includes(parsed.protocol)
    ? cleaned
    : null;
}

function sanitizeOriginPath(
  url: string | null | undefined,
): string | undefined {
  if (!url) return undefined;
  const parsed = URL.parse(url);
  return parsed && ["http:", "https:"].includes(parsed.protocol)
    ? `${parsed.origin}${parsed.pathname}`
    : undefined;
}

function originOfUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  const parsed = URL.parse(url);
  return parsed && ["http:", "https:"].includes(parsed.protocol)
    ? parsed.origin
    : undefined;
}

function pageUrlFromFieldKey(fieldKey: string | undefined): string | undefined {
  if (!fieldKey) return undefined;
  return sanitizeOriginPath(fieldKey.split("|")[0]);
}

function normalizedPostingScopeSegments(pathname: string): string[] {
  const segments = pathname.toLowerCase().split("/").filter(Boolean);
  while (
    segments.length > 1 &&
    TRAILING_STEP_SEGMENTS.has(segments[segments.length - 1] ?? "")
  ) {
    segments.pop();
  }
  return segments;
}

/**
 * Matches posting-route scope identically to `packages/job-finder`'s
 * `verified-upload-receipts.ts` so invalidations on one posting never clobber
 * uploads on another posting sharing the same ATS origin.
 */
function postingScopesOverlap(
  leftPageUrl: string | undefined,
  rightPageUrl: string | undefined,
): boolean {
  if (!leftPageUrl || !rightPageUrl) return true;
  const leftParsed = URL.parse(leftPageUrl);
  const rightParsed = URL.parse(rightPageUrl);
  if (!leftParsed || !rightParsed) return false;
  if (leftParsed.origin !== rightParsed.origin) return false;
  const leftRaw = leftParsed.pathname.toLowerCase().split("/").filter(Boolean);
  const rightRaw = rightParsed.pathname
    .toLowerCase()
    .split("/")
    .filter(Boolean);
  if (leftRaw.length === 0 || rightRaw.length === 0) return true;
  const leftScope = normalizedPostingScopeSegments(leftParsed.pathname);
  const rightScope = normalizedPostingScopeSegments(rightParsed.pathname);
  const shorter =
    leftScope.length <= rightScope.length ? leftScope : rightScope;
  const longer = leftScope.length <= rightScope.length ? rightScope : leftScope;
  if (shorter.length === 1) {
    return (
      leftScope.length === rightScope.length && leftScope[0] === rightScope[0]
    );
  }
  return shorter.every((segment, index) => longer[index] === segment);
}

function matchesUploadInvalidation(
  candidate: {
    origin?: string | undefined;
    pageUrl?: string | undefined;
    fileName: string;
  },
  invalidation: ApplicationUploadInvalidation,
): boolean {
  if (
    candidate.fileName.trim().toLowerCase() !==
    invalidation.fileName.trim().toLowerCase()
  ) {
    return false;
  }
  const candidateOrigin =
    originOfUrl(candidate.origin) ?? originOfUrl(candidate.pageUrl);
  if (!candidateOrigin || candidateOrigin !== invalidation.origin) {
    return false;
  }
  return postingScopesOverlap(
    sanitizeOriginPath(candidate.pageUrl),
    sanitizeOriginPath(invalidation.pageUrl),
  );
}

function filterInvalidatedCardAttachments(
  card: ApplicationReviewCard,
  invalidations: readonly ApplicationUploadInvalidation[] | undefined,
  fallbackPageUrl?: string | null,
): ApplicationReviewCard {
  if (!invalidations?.length || !card.attachments.length) return card;
  const fallbackSanitized = sanitizeOriginPath(card.pageUrl ?? fallbackPageUrl);
  const removed: ApplicationReviewCard["attachments"] = [];
  const attachments = card.attachments.filter((attachment) => {
    const pageUrl =
      pageUrlFromFieldKey(attachment.fieldKey) ?? fallbackSanitized;
    const origin = originOfUrl(pageUrl);
    const invalidated = invalidations.some((inv) =>
      matchesUploadInvalidation(
        { origin, pageUrl, fileName: attachment.fileName },
        inv,
      ),
    );
    if (invalidated) removed.push(attachment);
    return !invalidated;
  });
  if (!removed.length) return card;
  let letter = card.letter;
  const letterFields = letter?.fields ?? [];
  if (letter && letterFields.length) {
    const removedFields = new Set(
      removed.map((entry) => entry.field.trim().toLowerCase()),
    );
    if (
      letterFields.some((field) =>
        removedFields.has(field.trim().toLowerCase()),
      )
    ) {
      const remainingFields = letterFields.filter((field) => {
        const key = field.trim().toLowerCase();
        return (
          attachments.some(
            (attachment) => attachment.field.trim().toLowerCase() === key,
          ) ||
          card.answers.some(
            (answer) => answer.question.trim().toLowerCase() === key,
          )
        );
      });
      letter = remainingFields.length
        ? { ...letter, fields: remainingFields }
        : null;
    }
  }
  return { ...card, attachments, letter };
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

export function parseRebasedResumeArtifact(
  rawJson: string,
  dataDir: string | null,
): ApplicationResumeArtifact {
  const parsed = ApplicationResumeArtifactSchema.parse(JSON.parse(rawJson));
  const filePath = rebaseResumePdfPath(parsed.filePath, dataDir, {
    sha256: parsed.sha256,
  });
  return filePath === parsed.filePath ? parsed : { ...parsed, filePath };
}

export function getResumeArtifactFromStore(
  sql: JobStore["sql"],
  dataDir: string | null,
  applicationId: number,
  attempt?: number,
): ApplicationResumeArtifact | null {
  const current = sql(
    "SELECT resume_artifact_json FROM application_details WHERE application_id = ? AND (? IS NULL OR attempt = ?)",
  ).get(applicationId, attempt ?? null, attempt ?? null);
  const stored =
    current ??
    (attempt === undefined
      ? undefined
      : sql(
          "SELECT resume_artifact_json FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
        ).get(applicationId, attempt));
  return stored
    ? parseRebasedResumeArtifact(String(stored.resume_artifact_json), dataDir)
    : null;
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

/**
 * Records the authoritative live employer requisition URL an application
 * actually submitted on when `jobs.apply_url` is unset or non-specific,
 * adding ONLY that authoritative URL's canonical key without overwriting an
 * existing specific `jobs.apply_url` or registering intermediate receipts.
 */
export function recordAppliedRequisitionUrlFromStore(
  sql: JobStore["sql"],
  jobId: number,
  applicationId: number,
  receipt: SubmissionOutcomeRecord,
): void {
  const detail = sql(
    "SELECT execution_json, review_json FROM application_details WHERE application_id = ?",
  ).get(applicationId) as
    | { execution_json: string | null; review_json: string | null }
    | undefined;
  const receiptJson = JSON.stringify(receipt);
  const receiptDestinationUrl = extractAuthoritativeSendUrl({
    outcomeJson: receiptJson,
  });
  const authoritativeUrl =
    receiptDestinationUrl ??
    extractAuthoritativeSendUrl({
      executionJson: detail?.execution_json,
      reviewJson: detail?.review_json,
      outcomeJson: receiptJson,
    });
  if (!authoritativeUrl) return;
  const job = sql("SELECT url, apply_url FROM jobs WHERE id = ?").get(jobId) as
    | { url: string; apply_url: string | null }
    | undefined;
  if (!job) return;
  const hasSpecificStoredApplyUrl = Boolean(
    job.apply_url && isSpecificApplyUrl(job.apply_url),
  );
  if (
    !hasSpecificStoredApplyUrl ||
    (receiptDestinationUrl !== null &&
      normalizeUrl(job.apply_url!) !== normalizeUrl(receiptDestinationUrl))
  ) {
    sql("UPDATE jobs SET apply_url = ? WHERE id = ?").run(
      authoritativeUrl,
      jobId,
    );
  }
  const target = employerApplyTarget(job.url, authoritativeUrl);
  if (target) {
    sql("INSERT OR IGNORE INTO job_keys (key, job_id) VALUES (?, ?)").run(
      `url:${target}`,
      jobId,
    );
  }
}

function addUsage(
  left: ModelUsageTotals,
  right: ModelUsageTotals,
): ModelUsageTotals {
  return {
    calls: left.calls + right.calls,
    unreportedCalls: left.unreportedCalls + right.unreportedCalls,
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
    reasoningTokens: left.reasoningTokens + right.reasoningTokens,
    ...(left.estimated || right.estimated
      ? {
          estimated: {
            calls: (left.estimated?.calls ?? 0) + (right.estimated?.calls ?? 0),
            inputTokens:
              (left.estimated?.inputTokens ?? 0) +
              (right.estimated?.inputTokens ?? 0),
            outputTokens:
              (left.estimated?.outputTokens ?? 0) +
              (right.estimated?.outputTokens ?? 0),
            method: "utf8_bytes_div_4_visible_only" as const,
          },
        }
      : {}),
  };
}

function mergeMonotonicUsage(
  existing: ApplyExecutionResult["applyUsageTotals"] | null | undefined,
  candidate: ModelUsageTotals,
  preparationAttempts: number,
): ApplicationApplyUsageTotals {
  if (!existing) {
    return {
      ...candidate,
      preparationAttempts: Math.max(1, preparationAttempts),
    };
  }
  const hasEstimated = Boolean(existing.estimated || candidate.estimated);
  return {
    calls: Math.max(existing.calls, candidate.calls),
    unreportedCalls: Math.max(
      existing.unreportedCalls,
      candidate.unreportedCalls,
    ),
    inputTokens: Math.max(existing.inputTokens, candidate.inputTokens),
    outputTokens: Math.max(existing.outputTokens, candidate.outputTokens),
    cachedInputTokens: Math.max(
      existing.cachedInputTokens,
      candidate.cachedInputTokens,
    ),
    reasoningTokens: Math.max(
      existing.reasoningTokens,
      candidate.reasoningTokens,
    ),
    ...(hasEstimated
      ? {
          estimated: {
            calls: Math.max(
              existing.estimated?.calls ?? 0,
              candidate.estimated?.calls ?? 0,
            ),
            inputTokens: Math.max(
              existing.estimated?.inputTokens ?? 0,
              candidate.estimated?.inputTokens ?? 0,
            ),
            outputTokens: Math.max(
              existing.estimated?.outputTokens ?? 0,
              candidate.estimated?.outputTokens ?? 0,
            ),
            method: "utf8_bytes_div_4_visible_only" as const,
          },
        }
      : {}),
    preparationAttempts: Math.max(
      existing.preparationAttempts,
      preparationAttempts,
    ),
  };
}

function loadCumulativeProgressUsage(
  sql: JobStore["sql"],
  applicationId: number,
  throughAttempt: number,
): {
  totals: ModelUsageTotals | null;
  attemptCount: number;
  targetProgress: ApplicationAttemptProgress | null;
} {
  const rows = sql(
    `SELECT attempt, progress_json FROM application_attempt_progress
     WHERE application_id = ? AND attempt <= ? ORDER BY attempt ASC`,
  ).all(applicationId, throughAttempt) as {
    attempt: number;
    progress_json: string;
  }[];
  let totals: ModelUsageTotals | null = null;
  let attemptCount = 0;
  let targetProgress: ApplicationAttemptProgress | null = null;
  for (const row of rows) {
    let parsed: ApplicationAttemptProgress | null = null;
    try {
      const checked = ApplicationAttemptProgressSchema.safeParse(
        JSON.parse(row.progress_json),
      );
      if (checked.success) parsed = checked.data;
    } catch {
      parsed = null;
    }
    if (!parsed) continue;
    if (row.attempt === throughAttempt) targetProgress = parsed;
    if (parsed.usage && parsed.usage.calls > 0) {
      totals = totals ? addUsage(totals, parsed.usage) : parsed.usage;
      attemptCount += 1;
    }
  }
  return { totals, attemptCount, targetProgress };
}

export function isExecutionSubmitted(rawJson: string | null): boolean {
  if (!rawJson) return false;
  try {
    return (
      ApplyExecutionResultSchema.parse(JSON.parse(rawJson)).state ===
      "submitted"
    );
  } catch {
    return false;
  }
}

/**
 * Guarantees `application_details` (`execution_json` and `review_json`) is
 * durably populated whenever a confirmed submission settles — including when
 * the worker was manually stopped, aborted, or recovered from the send ledger
 * before `saveWork` ran. Never overwrites already-saved richer details, never
 * resurrects attempt-wide uploads onto an empty send snapshot, and never
 * fabricates answers for external-browser operator confirmations.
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

  const parsedAttempt = parseReceiptAttempt(applicationId, receipt.resultId);
  const targetAttempt = parsedAttempt ?? fallbackAttempt;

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
    const submittedAt = receipt.verifiedAt ?? receipt.attemptedAt;
    let wasNotSubmitted = false;
    try {
      const parsedExec = ApplyExecutionResultSchema.parse(
        JSON.parse(existing.execution_json),
      );
      wasNotSubmitted = parsedExec.state !== "submitted";
      const isEarlyConfirmation =
        parsedExec.checkpoints.length === 1 &&
        parsedExec.checkpoints[0]?.id === `checkpoint_${jobId}_confirmed`;
      const shouldRefreshUsage = Boolean(
        cumulativeUsage &&
        cumulativeUsage.calls > 0 &&
        (isEarlyConfirmation || wasNotSubmitted) &&
        cumulativeUsage.calls > (parsedExec.applyUsageTotals?.calls ?? 0),
      );
      if (wasNotSubmitted || shouldRefreshUsage) {
        const updatedExec = ApplyExecutionResultSchema.parse({
          ...parsedExec,
          ...(wasNotSubmitted
            ? {
                state: "submitted" as const,
                outcome: "submitted" as const,
                submittedAt: parsedExec.submittedAt ?? submittedAt,
                nextActionLabel: null,
              }
            : {}),
          ...(shouldRefreshUsage && cumulativeUsage
            ? {
                applyUsageTotals: mergeMonotonicUsage(
                  parsedExec.applyUsageTotals,
                  cumulativeUsage,
                  Math.max(usageAttemptCount, targetAttempt),
                ),
              }
            : {}),
        });
        sql(
          "UPDATE application_details SET execution_json = ? WHERE application_id = ? AND attempt = ?",
        ).run(JSON.stringify(updatedExec), applicationId, targetAttempt);
      }
    } catch {
      // Leave existing execution_json intact if parsing fails.
    }
    const invalidations = parsedProgress?.invalidatedUploadReceipts;
    const sendSnapshot = parsedProgress?.sends?.find(
      (entry) => entry.sendCallId === receipt.idempotencyKey,
    );
    if (
      (invalidations?.length && !sendSnapshot?.review) ||
      (wasNotSubmitted && sendSnapshot?.review)
    ) {
      try {
        const parsedReview = ApplicationReviewCardSchema.parse(
          JSON.parse(existing.review_json),
        );
        let reconciledReview = parsedReview;
        if (wasNotSubmitted && sendSnapshot?.review) {
          // Preserve the pre-press send snapshot's verified attachments verbatim
          // without retroactively applying post-submit form-clear invalidations.
          const snapshotReview = ApplicationReviewCardSchema.parse(
            sendSnapshot.review,
          );
          const snapshotOrigin = originOfUrl(snapshotReview.pageUrl);
          const existingOrigin = originOfUrl(parsedReview.pageUrl);
          const sameOrigin =
            !snapshotOrigin ||
            !existingOrigin ||
            snapshotOrigin === existingOrigin;
          reconciledReview =
            snapshotReview.answers.length > 0 ||
            parsedReview.answers.length === 0 ||
            !sameOrigin
              ? snapshotReview
              : {
                  ...parsedReview,
                  attachments: snapshotReview.attachments,
                };
        } else if (invalidations?.length && !sendSnapshot?.review) {
          reconciledReview = ApplicationReviewCardSchema.parse(
            filterInvalidatedCardAttachments(
              parsedReview,
              invalidations,
              parsedProgress?.pageUrl,
            ),
          );
        }
        const reconciledJson = JSON.stringify(reconciledReview);
        if (reconciledJson !== existing.review_json) {
          sql(
            "UPDATE application_details SET review_json = ? WHERE application_id = ? AND attempt = ?",
          ).run(reconciledJson, applicationId, targetAttempt);
        }
      } catch {
        // Leave existing review_json intact if parsing fails.
      }
    }
    return;
  }

  const archivedResume =
    !existing || existing.attempt !== targetAttempt
      ? getResumeArtifact(applicationId, targetAttempt)
      : null;

  // When a prior attempt's send is confirmed while a newer attempt only saved
  // non-submitted work (or no work), archive the newer attempt's draft resume
  // separately and restore `application_details` for `targetAttempt`.
  const replacingNewerNonSubmittedAttempt = Boolean(
    existing &&
    existing.attempt > targetAttempt &&
    archivedResume &&
    !isExecutionSubmitted(existing.execution_json),
  );
  // Never pair a prior attempt's confirmed receipt with a newer attempt's
  // draft PDF when the prior attempt's own resume artifact is unavailable, and
  // never overwrite a newer attempt that is already submitted.
  if (
    existing &&
    existing.attempt > targetAttempt &&
    !replacingNewerNonSubmittedAttempt
  ) {
    return;
  }
  if (
    existing &&
    existing.attempt !== targetAttempt &&
    !replacingNewerNonSubmittedAttempt &&
    existing.execution_json !== null &&
    existing.review_json !== null
  ) {
    return;
  }
  if (replacingNewerNonSubmittedAttempt && existing) {
    sql(`INSERT OR IGNORE INTO application_resume_archive
      (application_id, attempt, resume_artifact_json) VALUES (?, ?, ?)`).run(
      applicationId,
      existing.attempt,
      existing.resume_artifact_json,
    );
  }

  const preserveExistingAttempt = Boolean(
    existing &&
    existing.attempt !== targetAttempt &&
    !replacingNewerNonSubmittedAttempt &&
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
  const authorityEnvelopeId = replacingNewerNonSubmittedAttempt
    ? (receipt.authorityEnvelopeId ?? null)
    : (existing?.authority_envelope_id ?? receipt.authorityEnvelopeId ?? null);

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

  const invalidations = parsedProgress?.invalidatedUploadReceipts;
  const isInvalidatedProgressUpload = (candidate: {
    origin?: string | undefined;
    pageUrl?: string | undefined;
    fileName: string;
  }): boolean => {
    if (!invalidations?.length) return false;
    const pageUrl = candidate.pageUrl ?? parsedProgress?.pageUrl;
    return invalidations.some((inv) =>
      matchesUploadInvalidation(
        {
          origin: candidate.origin ?? originOfUrl(pageUrl),
          pageUrl,
          fileName: candidate.fileName,
        },
        inv,
      ),
    );
  };

  const progressAttachments = (): ApplicationReviewCard["attachments"] => {
    const fromReceipts = (parsedProgress?.uploadReceipts ?? [])
      .filter((entry) => !isInvalidatedProgressUpload(entry))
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
      .filter((entry) => !isInvalidatedProgressUpload(entry))
      .map((entry) => ({
        ...(entry.documentId ? { documentId: entry.documentId } : {}),
        label: entry.field.trim() || "Attachment",
        fileName: entry.fileName.trim() || "attachment",
        field: entry.field.trim() || "Attachment",
      }));
  };

  let reviewJson = replacingNewerNonSubmittedAttempt
    ? null
    : (existing?.review_json ?? null);
  let builtReviewCard: ApplicationReviewCard | null = null;
  if (reviewJson === null) {
    const sendSnapshot = parsedProgress?.sends?.find(
      (entry) => entry.sendCallId === receipt.idempotencyKey,
    );
    const isOperatorConfirmation = receipt.evidence.some(
      (entry) => entry.kind === "operator_confirmation",
    );
    if (sendSnapshot?.review) {
      // Preserve the pre-press send snapshot's exact attachment list (including
      // explicit []) without letting post-submit form clears or redirects strip it.
      builtReviewCard = ApplicationReviewCardSchema.parse(sendSnapshot.review);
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

  let executionJson = replacingNewerNonSubmittedAttempt
    ? null
    : (existing?.execution_json ?? null);
  let upgradedExistingExecution = false;
  if (executionJson !== null && !isExecutionSubmitted(executionJson)) {
    try {
      const parsedExec = ApplyExecutionResultSchema.parse(
        JSON.parse(executionJson),
      );
      const updatedExec = ApplyExecutionResultSchema.parse({
        ...parsedExec,
        state: "submitted",
        outcome: "submitted",
        submittedAt: parsedExec.submittedAt ?? submittedAt,
        nextActionLabel: null,
        ...(cumulativeUsage &&
        cumulativeUsage.calls > (parsedExec.applyUsageTotals?.calls ?? 0)
          ? {
              applyUsageTotals: mergeMonotonicUsage(
                parsedExec.applyUsageTotals,
                cumulativeUsage,
                Math.max(usageAttemptCount, targetAttempt),
              ),
            }
          : {}),
      });
      executionJson = JSON.stringify(updatedExec);
      upgradedExistingExecution = true;
    } catch {
      executionJson = null;
    }
  }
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
      ...(cumulativeUsage && cumulativeUsage.calls > 0
        ? {
            applyUsageTotals: {
              ...cumulativeUsage,
              preparationAttempts: Math.max(1, usageAttemptCount),
            },
          }
        : {}),
    });
    executionJson = JSON.stringify(execution);
  }

  if (replacingNewerNonSubmittedAttempt || upgradedExistingExecution) {
    sql(`INSERT INTO application_details
      (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET
      attempt = excluded.attempt,
      resume_artifact_json = excluded.resume_artifact_json,
      execution_json = excluded.execution_json,
      review_json = ${replacingNewerNonSubmittedAttempt ? "excluded.review_json" : "COALESCE(application_details.review_json, excluded.review_json)"},
      authority_envelope_id = ${replacingNewerNonSubmittedAttempt ? "excluded.authority_envelope_id" : "COALESCE(application_details.authority_envelope_id, excluded.authority_envelope_id)"}`).run(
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
}

/**
 * Queue the employer's listings in the same transaction as the new history.
 * Active pipeline rows (`shortlisted`, `resume`) refresh automatically once
 * Apply is idle (`fit_stale = 1`); already-scored `found` rows stay
 * view-deferred (`fit_stale = 4`) until viewed in Find Jobs, avoiding
 * hundreds-of-jobs mid-wave `fit_stale=1` churn while keeping explicit
 * user-requested re-scores (`fit_stale = 5`) and already-queued rows intact.
 * Keep the model's previous score visible until it can judge the new facts.
 */
export function invalidateEmployerFits(
  store: JobStore,
  company: string,
  triggerApplicationId?: number | null,
): void {
  const key = normalizeEmployerKey(company);
  if (!key) return;

  const { sql } = store;
  const companies = sql(
    `SELECT DISTINCT company FROM jobs
     WHERE stage IN ('found', 'shortlisted', 'resume')
       AND hide_owner IS NOT 'closed_listing'`,
  ).all() as { company: string }[];
  const matching = companies
    .filter((row) => normalizeEmployerKey(row.company) === key)
    .map((row) => row.company);
  if (!matching.length) return;

  const terminalForInvalidation = `(
    ${ALWAYS_TERMINAL_FIT_OUTCOME}
    OR (
      j.stage IN ('shortlisted', 'resume')
      AND (
        EXISTS (
          SELECT 1 FROM resumes r
          WHERE r.job_id = j.id
            AND r.state = 'failed'
            AND coalesce(r.recoverable_read, 0) = 0
        )
        OR EXISTS (
          SELECT 1 FROM applications a
          WHERE a.job_id = j.id
            AND a.state IN ('stopped', 'failed')
            ${
              triggerApplicationId != null
                ? "AND NOT (a.id = ? AND a.state = 'stopped')"
                : ""
            }
        )
      )
    )
  )`;
  const params: (number | string)[] =
    triggerApplicationId != null
      ? [triggerApplicationId, JSON.stringify(matching)]
      : [JSON.stringify(matching)];

  const rows = sql(
    `UPDATE jobs AS j SET fit_stale = CASE
       WHEN j.fit_stale = 5 THEN 5
       WHEN j.stage IN ('shortlisted', 'resume') AND NOT ${PARKED_NEEDS_YOU_APPLICATION} THEN 1
       WHEN j.fit_stale IN (1, 2) THEN j.fit_stale
       WHEN j.fit_score >= 0 THEN 4
       ELSE j.fit_stale
     END
     WHERE j.stage IN ('found', 'shortlisted', 'resume')
       AND j.hide_owner IS NOT 'closed_listing'
       AND NOT ${terminalForInvalidation}
       AND j.company IN (SELECT value FROM json_each(?))
     RETURNING id, stage, fit_stale, fit_score`,
  ).all(...params) as {
    id: number;
    stage: JobStage;
    fit_stale: number;
    fit_score: number;
  }[];
  if (!rows.length) return;
  const jobIds = rows.map(({ id }) => id);
  const priorityReadyIds = rows
    .filter(
      (row) =>
        row.fit_score === -1 || row.fit_stale === 1 || row.fit_stale === 2,
    )
    .map(({ id }) => id);
  const readyCount = rows.filter(
    (row) =>
      row.fit_score === -1 ||
      row.fit_stale === 1 ||
      row.fit_stale === 2 ||
      row.fit_stale === 5,
  ).length;
  const deferredCount = rows.filter((row) => row.fit_stale === 4).length;
  traceEvent("fit_employer_invalidated", {
    company,
    jobIds,
    count: jobIds.length,
    readyCount,
    deferredCount,
    ...(triggerApplicationId != null ? { triggerApplicationId } : {}),
  });
  store.notify({
    cause: "application_fit",
    stages: [...new Set(rows.map((row) => row.stage))],
    ids:
      jobIds.length <= 200
        ? jobIds
        : priorityReadyIds.length <= 200
          ? priorityReadyIds
          : null,
    searchId: null,
  });
}
