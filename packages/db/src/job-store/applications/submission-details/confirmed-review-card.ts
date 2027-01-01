import {
  ApplicationReviewCardSchema,
  type ApplicationReviewCard,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { originOfUrl, matchesUploadInvalidation } from "../preparation/upload-invalidation";
import type {
  ConfirmedProgress,
  ExistingApplicationDetails,
  ConfirmedApplicationJob,
} from "./confirmed-detail-types";
export function buildConfirmedReview(input: {
  existing: ExistingApplicationDetails | undefined;
  replacingNonSubmittedAttempt: boolean;
  parsedProgress: ConfirmedProgress["targetProgress"];
  receipt: SubmissionOutcomeRecord;
  job: ConfirmedApplicationJob | undefined;
  submittedAt: string;
  fallbackUrl: string | null;
}) {
  const {
    existing,
    replacingNonSubmittedAttempt,
    parsedProgress,
    receipt,
    job,
    submittedAt,
    fallbackUrl,
  } = input;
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

  let reviewJson = replacingNonSubmittedAttempt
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
  return { reviewJson, builtReviewCard };
}
