import {
  ApplicationReviewCardSchema,
  intendedAccountEmail,
  type ApplicationReviewAnswer,
  type ApplicationReviewCard,
  type CandidateProfile,
} from "@nestor/contracts";

function leafLabel(question: string): string {
  const trimmed = question.trim();
  if (trimmed.includes("—")) return trimmed.split("—").at(-1)!.trim();
  return trimmed;
}

function reviewHasCandidateName(
  answers: readonly ApplicationReviewAnswer[],
): boolean {
  return answers.some((entry) => {
    const value = entry.answer.trim();
    if (!value) return false;
    const raw = (entry.question || entry.fieldKey || "").toLowerCase();
    const leaf = leafLabel(raw).toLowerCase();
    return (
      (/\b(?:full name|first name|your name|name|nombre|vorname|nachname)\b/u.test(
        leaf,
      ) ||
        /\bname\b.*\b(?:first|last|full)\b/u.test(raw)) &&
      !/company|employer|preferred|school|university|agency/u.test(leaf)
    );
  });
}

function reviewHasCandidateEmail(
  answers: readonly ApplicationReviewAnswer[],
): boolean {
  return answers.some((entry) => {
    const value = entry.answer.trim();
    if (!value || !value.includes("@")) return false;
    const leaf = leafLabel(
      entry.question || entry.fieldKey || "",
    ).toLowerCase();
    return /\b(?:e-?mail|correo)\b/u.test(leaf);
  });
}

/**
 * Supplement missing canonical candidate Name and Email from Profile on an
 * own_browser handoff reviewCard (e.g. when OAuth / account headers pre-filled
 * them without editable form inputs).
 */
export function supplementOwnBrowserIdentityAnswers(
  card: ApplicationReviewCard | null,
  profile: CandidateProfile,
  fallback: {
    siteLabel: string;
    pageUrl: string | null;
    preparedAt?: string;
  },
): ApplicationReviewCard | null {
  const existingAnswers = card?.answers ?? [];
  const canonicalName =
    profile.fullName?.trim() ||
    [profile.firstName?.trim(), profile.lastName?.trim()]
      .filter(Boolean)
      .join(" ") ||
    null;
  const canonicalEmail = intendedAccountEmail(profile);

  const supplemented: ApplicationReviewAnswer[] = [];
  if (canonicalName && !reviewHasCandidateName(existingAnswers)) {
    supplemented.push({
      fieldKey: "profile.fullName",
      control: "text",
      sourceId: "profile.fullName",
      question: "Full name",
      answer: canonicalName,
      source: "your profile",
      written: false,
      groundedIn: ["Profile full name"],
    });
  }
  if (canonicalEmail && !reviewHasCandidateEmail(existingAnswers)) {
    supplemented.push({
      fieldKey: "profile.email",
      control: "text",
      sourceId: "profile.email",
      question: "Email",
      answer: canonicalEmail,
      source: "your profile",
      written: false,
      groundedIn: ["Profile email"],
    });
  }
  if (supplemented.length === 0) return card;
  if (!card) {
    const safeUrl =
      fallback.pageUrl && URL.canParse(fallback.pageUrl)
        ? fallback.pageUrl
        : null;
    return ApplicationReviewCardSchema.parse({
      siteLabel: fallback.siteLabel,
      pageUrl: safeUrl,
      answers: supplemented,
      attachments: [],
      letter: null,
      waitingOnYou: [],
      preparedAt: fallback.preparedAt ?? new Date().toISOString(),
    });
  }
  return {
    ...card,
    answers: [...supplemented, ...card.answers],
  };
}
