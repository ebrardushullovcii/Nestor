import {
  type ApplicationReviewCard,
  ApplicationReviewCardSchema,
} from "@nestor/contracts";
import {
  resolveReviewSteps,
  mergeObservedFieldKeys,
} from "./apply-review-card-continuation";
import { mergeReviewAnswers, readReviewAnswers } from "./apply-review-answers";
import {
  mergeReviewAttachments,
  readEarlierAttachments,
} from "../documents/apply-review-attachments";

/** The address and recorded step identify a screen, without interpreting its label. */
function reviewFieldOrigin(fieldKey: string | undefined): string | null {
  const rawUrl = fieldKey?.split("|")[0];
  return rawUrl ? (URL.parse(rawUrl)?.origin ?? null) : null;
}

/** Keep only prior review entries from the active application form's origin. */
export function scopeReviewCardToSameOrigin(
  previous: ApplicationReviewCard | null,
  current: ApplicationReviewCard | null,
): ApplicationReviewCard | null {
  if (!previous || !current) return previous;
  const activeOrigins = new Set<string>(
    [
      ...current.answers.map((entry) => reviewFieldOrigin(entry.fieldKey)),
      ...current.attachments.map((entry) => reviewFieldOrigin(entry.fieldKey)),
      ...(current.observedFieldKeys ?? []).map((key) => reviewFieldOrigin(key)),
    ].filter((origin): origin is string => Boolean(origin)),
  );
  if (!activeOrigins.size) {
    const pageOrigin = URL.parse(current.pageUrl ?? "")?.origin;
    if (!pageOrigin) return previous;
    activeOrigins.add(pageOrigin);
  }
  const previousPageOrigin = URL.parse(previous.pageUrl ?? "")?.origin ?? null;
  const matchesOrigin = (fieldKey: string | undefined): boolean => {
    const keyOrigin = reviewFieldOrigin(fieldKey);
    return keyOrigin
      ? activeOrigins.has(keyOrigin)
      : previousPageOrigin !== null && activeOrigins.has(previousPageOrigin);
  };
  return {
    ...previous,
    answers: previous.answers.filter((entry) => matchesOrigin(entry.fieldKey)),
    attachments: previous.attachments.filter((entry) =>
      matchesOrigin(entry.fieldKey),
    ),
    ...(previous.observedFieldKeys
      ? {
          observedFieldKeys: previous.observedFieldKeys.filter((key) =>
            matchesOrigin(key),
          ),
        }
      : {}),
    ...(previous.letter &&
    (previousPageOrigin === null || !activeOrigins.has(previousPageOrigin))
      ? { letter: null }
      : {}),
  };
}

/** A continuation adds to the retained form review; latest fields win. */
export function mergeApplyReviewCards(
  previous: ApplicationReviewCard | null,
  current: ApplicationReviewCard | null,
  options: { freshPreparation?: boolean } = {},
): ApplicationReviewCard | null {
  if (!current) return options.freshPreparation ? null : previous;
  if (!previous) return current;

  const steps = resolveReviewSteps(previous, current, options);
  const { retainEarlier } = steps;
  const observedFieldKeys = mergeObservedFieldKeys(previous, current, steps);
  const filteredAnswers = readReviewAnswers(previous, current, steps);
  const earlierAttachments = readEarlierAttachments(previous, current, steps);
  const mergedAnswers = mergeReviewAnswers(previous, current, filteredAnswers);
  const mergedAttachments = mergeReviewAttachments(
    previous,
    current,
    earlierAttachments,
  );

  const retainPreviousLetter = keepPreviousLetter(
    previous,
    current,
    { mergedAnswers, mergedAttachments },
    options,
  );
  const mergedAttachmentReceipt =
    mergedAttachments.length > 0
      ? {
          mode: "file_uploaded" as const,
          fileInputObserved: true,
          uploadsAttempted: Math.max(
            current.attachmentReceipt?.uploadsAttempted ?? 0,
            previous.attachmentReceipt?.uploadsAttempted ?? 0,
            mergedAttachments.length,
          ),
        }
      : (current.attachmentReceipt ??
        (retainEarlier ? previous.attachmentReceipt : undefined));
  return ApplicationReviewCardSchema.parse({
    ...current,
    ...(previous.intermediateSaved || current.intermediateSaved
      ? { intermediateSaved: true }
      : {}),
    ...(retainEarlier && current.observedFieldKeys
      ? {
          observedFieldKeys: [...observedFieldKeys],
        }
      : {}),
    answers: mergedAnswers,
    attachments: mergedAttachments,
    ...(mergedAttachmentReceipt
      ? { attachmentReceipt: mergedAttachmentReceipt }
      : {}),
    letter: current.letter ?? (retainPreviousLetter ? previous.letter : null),
  });
}

/**
 * A fresh preparation that found the earlier letter already on the form
 * (the same file in the same field, or the same text) filled nothing, so its
 * own card has no letter; the letter going out is still the earlier one.
 */
function letterStillOnForm(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
): boolean {
  const letter = previous.letter;
  const fields = letter?.fields ?? [];
  if (!letter || fields.length === 0) return false;
  return (
    current.attachments.some(
      (attachment) =>
        fields.includes(attachment.field) &&
        previous.attachments.some(
          (earlier) =>
            earlier.field === attachment.field &&
            earlier.fileName === attachment.fileName,
        ),
    ) ||
    current.answers.some(
      (answer) =>
        fields.includes(answer.question) &&
        answer.answer.trim() === letter.text.trim(),
    )
  );
}

function keepPreviousLetter(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
  merged: {
    mergedAnswers: ApplicationReviewCard["answers"];
    mergedAttachments: ApplicationReviewCard["attachments"];
  },
  options: { freshPreparation?: boolean },
) {
  const { mergedAnswers, mergedAttachments } = merged;
  const previousLetterBacked = (card: ApplicationReviewCard): boolean => {
    const fields = previous.letter?.fields ?? [];
    if (!previous.letter || !fields.length) return false;
    return (
      card.attachments.some((attachment) =>
        fields.includes(attachment.field),
      ) || card.answers.some((answer) => fields.includes(answer.question))
    );
  };
  const retainPreviousLetter =
    previous.letter &&
    (!options.freshPreparation || letterStillOnForm(previous, current)) &&
    (!previousLetterBacked(previous) ||
      previousLetterBacked({
        ...previous,
        answers: mergedAnswers,
        attachments: mergedAttachments,
      }));
  return retainPreviousLetter;
}
