import type { ApplicationAfterPressObservation } from "@nestor/contracts";
import { sanitizeRecordedUrl, traceSafe } from "@nestor/core/run-trace";
import type { ApplyFormObservation } from "./types";

export const safePageUrl = (url: string | null | undefined) =>
  url?.split(/[?#]/u)[0] ?? null;

// The page as the model read it, kept whole with the send so a restart or a
// later receipt check sees everything the site said, not only a summary or
// the first part of it: a confirmation or error can sit below a long page.
export const sendEvidencePage = (
  observation: ApplyFormObservation,
  tab: "same" | "other",
): Pick<
  ApplicationAfterPressObservation,
  | "observedAt"
  | "pageUrl"
  | "title"
  | "pageText"
  | "validationErrors"
  | "otherTab"
> => {
  const safeText = (value: string) => String(traceSafe(value));
  const pageUrl = safePageUrl(sanitizeRecordedUrl(observation.url));
  const text = safeText(
    (observation.bodyTextForQuestions ?? observation.bodyTextExcerpt)
      .replace(/[ \t]+\n/gu, "\n")
      .replace(/\n{3,}/gu, "\n\n")
      .trim(),
  );
  return {
    observedAt: observation.observedAt,
    ...(pageUrl ? { pageUrl: safeText(pageUrl) } : {}),
    ...(observation.title ? { title: safeText(observation.title) } : {}),
    ...(text ? { pageText: text } : {}),
    ...(observation.validationErrors.length
      ? { validationErrors: observation.validationErrors.map(safeText) }
      : {}),
    ...(tab === "other" ? { otherTab: true } : {}),
  };
};

export const sendEvidenceKey = (facts: ApplicationAfterPressObservation) =>
  JSON.stringify([
    facts.pageUrl,
    facts.title,
    facts.headings,
    facts.pageText,
    facts.validationErrors,
    facts.sendControlPresent,
  ]);
