import {
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  type ApplicationAnswerDependencies,
  type ApplicationApplyUsageTotals,
  type ApplicationAttemptProgress,
  type ApplicationReviewCard,
  type ApplicationUploadReceipt,
  type ApplyExecutionResult,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  sanitizeDurableMailboxEvidence,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import {
  filterInvalidatedReviewAttachments,
  selectReviewWithSendSnapshot,
} from "../applying/verified-upload-receipts";

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw || isVerificationMailboxUrl(raw)) return null;
  const cleaned = sanitizeRecordedUrl(raw);
  if (!cleaned) return null;
  const parsed = URL.parse(cleaned);
  return parsed && ["http:", "https:"].includes(parsed.protocol)
    ? cleaned
    : null;
}

export function parseReceiptAttemptNumber(
  applicationId: number,
  resultId: string,
): number | null {
  const prefix = `application_${applicationId}_attempt_`;
  if (!resultId.startsWith(prefix)) return null;
  const parsed = Number(resultId.slice(prefix.length));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Resolves a safe non-mailbox HTTP(S) destination URL for send-ledger
 * evidence, falling back to the employer/application URL whenever the raw URL
 * is missing, invalid, or points at a private verification mailbox.
 */
export function resolveSafeSendDestinationUrl(
  rawPageUrl: string | null | undefined,
  fallbackUrl: string,
  extraFallbacks?: readonly (string | null | undefined)[],
): URL {
  const safe = safeHttpUrl(rawPageUrl);
  if (safe) return new URL(safe);
  const safeFallback = safeHttpUrl(fallbackUrl);
  if (safeFallback) return new URL(safeFallback);
  for (const candidate of extraFallbacks ?? []) {
    const safeCandidate = safeHttpUrl(candidate);
    if (safeCandidate) return new URL(safeCandidate);
  }
  return new URL("https://application.invalid/");
}

/**
 * Builds durable `ApplyExecutionResult` and `ApplicationReviewCard` snapshots
 * immediately upon send confirmation so manual `Stop`, abort, or crash before
 * `finish` never loses the submitted receipt, answers, or verified PDF badge.
 */
export function buildConfirmedSubmissionDetails(input: {
  jobId: number;
  company: string;
  targetUrl: string;
  receipt: SubmissionOutcomeRecord;
  sendSnapshot?:
    | NonNullable<ApplicationAttemptProgress["sends"]>[number]
    | undefined;
  review?: ApplicationReviewCard | null | undefined;
  currentReview?: ApplicationReviewCard | null | undefined;
  attemptProgress?: ApplicationAttemptProgress | undefined;
  attemptUploadReceipts: readonly ApplicationUploadReceipt[];
  previousPickerAttempts?: ApplyExecutionResult["pickerAttempts"] | undefined;
  applyUsageTotals: ApplicationApplyUsageTotals | null;
  answerDependencies: ApplicationAnswerDependencies;
  durableEvidenceOptions?:
    | Parameters<typeof sanitizeDurableMailboxEvidence>[1]
    | undefined;
}): {
  execution: ApplyExecutionResult;
  reviewCard: ApplicationReviewCard | null;
} {
  const {
    jobId,
    company,
    targetUrl,
    receipt,
    sendSnapshot,
    review,
    currentReview,
    attemptProgress,
    attemptUploadReceipts,
    previousPickerAttempts,
    applyUsageTotals,
    answerDependencies,
    durableEvidenceOptions,
  } = input;

  const submittedAt = receipt.verifiedAt ?? receipt.attemptedAt;
  const rawEvidence =
    receipt.evidence.map((entry) => entry.summary.trim()).find(Boolean) ??
    receipt.browserAction?.detail?.trim() ??
    "Application submitted.";
  const summary =
    sanitizeDurableMailboxEvidence(
      rawEvidence,
      durableEvidenceOptions,
    ).trim() || "Application submitted.";

  const receiptDestination = receipt.evidence[0]?.destination;
  const receiptDestinationUrl = receiptDestination
    ? safeHttpUrl(receiptDestination.origin + receiptDestination.safePath)
    : null;
  const fallbackPageUrl =
    safeHttpUrl(sendSnapshot?.review.pageUrl) ??
    safeHttpUrl(attemptProgress?.pageUrl) ??
    receiptDestinationUrl ??
    safeHttpUrl(targetUrl);

  // A pre-press sendSnapshot was already filtered against pre-press upload
  // invalidations when captured; never let post-submit form clears/redirects
  // strip verified attachments from the confirmed send snapshot.
  const reviewCard = sendSnapshot?.review
    ? selectReviewWithSendSnapshot(
        sendSnapshot.review,
        review ?? currentReview ?? null,
      )
    : filterInvalidatedReviewAttachments(
        review ??
          currentReview ??
          (() => {
            const dedupedAnswers = new Map<string, string>();
            for (const entry of attemptProgress?.filledValues ?? []) {
              const field = entry.field.trim();
              const value = entry.value.trim();
              if (field && value) dedupedAnswers.set(field, value);
            }
            const attachments =
              attemptUploadReceipts.length > 0
                ? attemptUploadReceipts.map((entry) => ({
                    ...(entry.fieldKey ? { fieldKey: entry.fieldKey } : {}),
                    ...(entry.documentId
                      ? { documentId: entry.documentId }
                      : {}),
                    label: entry.label.trim() || "Attachment",
                    fileName: entry.fileName.trim() || "attachment",
                    field: entry.field.trim() || "Attachment",
                    ...(entry.savedSha256
                      ? { savedSha256: entry.savedSha256 }
                      : {}),
                    ...(entry.origin ? { origin: entry.origin } : {}),
                    ...(entry.uploadedAt
                      ? { uploadedAt: entry.uploadedAt }
                      : {}),
                  }))
                : (attemptProgress?.uploadedFiles ?? []).map((entry) => ({
                    ...(entry.documentId
                      ? { documentId: entry.documentId }
                      : {}),
                    label: entry.field.trim() || "Attachment",
                    fileName: entry.fileName.trim() || "attachment",
                    field: entry.field.trim() || "Attachment",
                  }));
            return ApplicationReviewCardSchema.parse({
              siteLabel: company.trim() || "Employer",
              pageUrl: fallbackPageUrl,
              answers: [...dedupedAnswers.entries()].map(
                ([question, answer]) => ({
                  question,
                  answer,
                  source: "recorded before submission",
                  written: false,
                  groundedIn: [],
                }),
              ),
              attachments,
              letter: null,
              waitingOnYou: [],
              preparedAt: submittedAt,
            });
          })(),
        attemptProgress?.invalidatedUploadReceipts,
        attemptProgress?.pageUrl,
      );

  const replayLastUrl = safeHttpUrl(reviewCard?.pageUrl) ?? fallbackPageUrl;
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
    pickerAttempts: previousPickerAttempts ?? [],
    applyUsageTotals,
    answerDependencies,
  });

  return { execution, reviewCard };
}
