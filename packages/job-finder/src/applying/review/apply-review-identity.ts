import type { ApplicationReviewCard } from "@nestor/contracts";
import { reviewQuestionKey } from "./apply-review-card";

const answerPeers = (card: ApplicationReviewCard) =>
  card.answers.map((entry) => ({ ...entry, label: entry.question }));

const attachmentPeers = (card: ApplicationReviewCard) =>
  card.attachments.map((entry) => ({ ...entry, label: entry.field }));

export const answerKey = (
  card: ApplicationReviewCard,
  entry: ApplicationReviewCard["answers"][number],
) => reviewQuestionKey(entry.fieldKey, entry.question, answerPeers(card));

export const attachmentKey = (
  card: ApplicationReviewCard,
  entry: ApplicationReviewCard["attachments"][number],
) => reviewQuestionKey(entry.fieldKey, entry.field, attachmentPeers(card));

export function reviewStepKey(fieldKey: string | undefined): string | null {
  const parts = fieldKey?.split("|");
  return parts && parts.length >= 4 && parts[0]
    ? `${parts[0]}|${parts[1]}`
    : null;
}
