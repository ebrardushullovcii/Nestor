import type { ApplyAgentResult } from "@nestor/browser-agent";
import {
  type ApplicationReviewCard,
  sanitizeReviewGroundingEntries,
  sanitizeReviewUserLabel,
  isNonApplicationFormNoiseAnswer,
  ApplicationReviewCardSchema,
} from "@nestor/contracts";

export function reviewQuestionKey(
  fieldKey: string | undefined,
  label: string,
  siblings: readonly { fieldKey?: string | undefined; label: string }[] = [],
): string {
  if (!fieldKey) return label;
  const parts = fieldKey.split("|");
  if (parts.length < 4) return fieldKey;
  const base = `${parts[0]}|${parts[1]}|${label}`;
  if (parts[2]?.startsWith("field:"))
    return `${base}|${parts[2].split(":").at(-1)}`;
  const same = siblings.filter((entry) => {
    const peer = entry.fieldKey?.split("|");
    return (
      peer &&
      peer.length >= 4 &&
      `${peer[0]}|${peer[1]}|${entry.label}` === base
    );
  });
  const ordinal = same.findIndex((entry) => entry.fieldKey === fieldKey);
  // Equal-worded questions on one screen remain separate by their order.
  // Temporary handles never become the identity of a unique question.
  return `${base}|${same.length > 1 ? Math.max(0, ordinal) : 0}`;
}

export function buildApplyReviewCard(input: {
  result:
    | ApplyAgentResult
    | Pick<
        ApplyAgentResult,
        | "reviewFilled"
        | "filled"
        | "reviewAttachments"
        | "attachments"
        | "attachmentReceipt"
        | "pauses"
        | "finalUrl"
        | "reviewObservedFieldKeys"
      >;
  siteLabel: string;
  intendedEmail?: string | null;
  preparedAt: string;
  intermediateSaved?: boolean;
}): ApplicationReviewCard {
  const filled = input.result.reviewFilled ?? input.result.filled;
  const attached = input.result.reviewAttachments ?? input.result.attachments;
  const letterEntry = filled.find(
    (entry) => entry.questionKind === "cover_letter",
  );
  const attachedLetter = attached.find((entry) => entry.reviewText)?.reviewText;
  const reviewDraft = input.result.pauses.find(
    (pause) => pause.reviewDraft,
  )?.reviewDraft;
  const fullText = (text: string): string => (text.trim() ? text : "-");
  const clampGrounding = (
    notes: readonly string[],
    answerSource?: string,
  ): string[] =>
    sanitizeReviewGroundingEntries(notes, { answerSource }).map((note) =>
      fullText(note),
    );

  const answers = [
    ...new Map(
      filled.map((entry) => [entry.fieldKey ?? entry.label, entry]),
    ).values(),
  ]
    .map((entry) => {
      const source = fullText(
        sanitizeReviewUserLabel(entry.answer.provenanceLabel),
      );
      return {
        ...(entry.fieldKey ? { fieldKey: entry.fieldKey } : {}),
        ...(entry.control ? { control: entry.control } : {}),
        question: fullText(sanitizeReviewUserLabel(entry.label)),
        answer: fullText(entry.answer.value),
        source,
        sourceId: entry.answer.sourceId,
        written:
          entry.answer.sourceKind === "generated" &&
          !entry.answer.sourceId.startsWith("observed."),
        groundedIn: clampGrounding(entry.answer.groundedIn, source),
      };
    })
    .filter(
      (answer) =>
        !isNonApplicationFormNoiseAnswer(answer, input.result.finalUrl ?? null),
    );

  return ApplicationReviewCardSchema.parse({
    siteLabel: fullText(input.siteLabel),
    ...(input.intendedEmail ? { intendedEmail: input.intendedEmail } : {}),
    pageUrl: input.result.finalUrl,
    ...(input.intermediateSaved ? { intermediateSaved: true } : {}),
    ...(input.result.reviewObservedFieldKeys
      ? { observedFieldKeys: input.result.reviewObservedFieldKeys }
      : {}),
    answers,
    attachments: [
      ...new Map(
        attached.map((entry) => [entry.fieldKey ?? entry.controlLabel, entry]),
      ).values(),
    ].map((attachment) => ({
      ...(attachment.fieldKey ? { fieldKey: attachment.fieldKey } : {}),
      ...(attachment.documentId ? { documentId: attachment.documentId } : {}),
      ...(attachment.retained ? { retained: true as const } : {}),
      label: fullText(attachment.label),
      fileName: fullText(attachment.fileName),
      field: fullText(attachment.controlLabel),
      ...(attachment.savedSha256
        ? { savedSha256: attachment.savedSha256 }
        : {}),
      ...(attachment.origin ? { origin: attachment.origin } : {}),
      ...(attachment.at ? { uploadedAt: attachment.at } : {}),
    })),
    ...(input.result.attachmentReceipt
      ? { attachmentReceipt: input.result.attachmentReceipt }
      : {}),
    letter: reviewDraft
      ? {
          text: fullText(reviewDraft.text),
          groundedIn: clampGrounding(reviewDraft.groundedIn),
          reviewReason: fullText(reviewDraft.reason),
        }
      : letterEntry
        ? {
            fields: [
              ...filled
                .filter((entry) => entry.questionKind === "cover_letter")
                .map((entry) => entry.label),
              ...attached
                .filter((entry) => entry.reviewText)
                .map((entry) => entry.controlLabel),
            ],
            text: fullText(letterEntry.answer.value),
            groundedIn: clampGrounding(letterEntry.answer.groundedIn),
          }
        : attachedLetter
          ? {
              fields: attached
                .filter((entry) => entry.reviewText)
                .map((entry) => entry.controlLabel),
              text: fullText(attachedLetter.text),
              groundedIn: clampGrounding(attachedLetter.groundedIn),
            }
          : null,
    waitingOnYou: input.result.pauses
      .map((pause) => pause.summary)
      .map((summary) => fullText(summary)),
    preparedAt: input.preparedAt,
  });
}
