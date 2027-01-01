import {
  postingScopesOverlap,
  type ApplicationReviewCard,
  type ApplicationUploadInvalidation,
} from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";

export function safeHttpUrl(raw: string | null | undefined): string | null {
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

export function originOfUrl(
  url: string | null | undefined,
): string | undefined {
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

export function matchesUploadInvalidation(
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

export function filterInvalidatedCardAttachments(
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
