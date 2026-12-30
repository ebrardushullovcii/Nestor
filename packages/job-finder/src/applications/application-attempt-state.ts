import type { ApplyAgentResult } from "@nestor/browser-agent";
import type {
  ApplicationAttemptProgress,
  ApplicationReviewCard,
  ApplicationUploadReceipt,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";

export function createSendState() {
  return {
    sentDuringPreparation: null as SubmissionOutcomeRecord | null,
  };
}

export function createFormProgress() {
  return {
    agent: null as ApplyAgentResult | null,
    review: null as ApplicationReviewCard | null,
    currentReview: null as ApplicationReviewCard | null,
    attemptProgress: undefined as ApplicationAttemptProgress | undefined,
    attemptUploadReceipts: [] as ApplicationUploadReceipt[],
    // A partial review can replace attemptUploadReceipts before settlement.
    liveUploadReceipts: [] as ApplicationUploadReceipt[],
  };
}

export function createConfirmedProgress() {
  return {
    lastPersistedUsageCalls: 0,
    confirmedReviewCard: null as ApplicationReviewCard | null,
    persistedConfirmedReceipt: null as SubmissionOutcomeRecord | null,
    pendingConfirmedReceipt: null as SubmissionOutcomeRecord | null,
    persistedConfirmedUsageCalls: 0,
  };
}
