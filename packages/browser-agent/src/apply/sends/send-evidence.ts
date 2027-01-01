import type { ApplicationAfterPressObservation } from "@nestor/contracts";
import { sanitizeRecordedUrl, traceSafe } from "@nestor/core/run-trace";
import type { ApplyAgentConfig } from "../types";
import type { ApplyFormObservation } from "../../page/page-types";
import type { PressControl } from "../run/run-records";

type PriorSiteSendOutcomeEntry = Awaited<
  ReturnType<NonNullable<ApplyAgentConfig["readPriorSiteSendOutcomes"]>>
>[number];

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

export function formatSendRequestProblem(
  request: ApplicationAfterPressObservation["requests"][number],
): string {
  if (request.failure !== null) {
    return request.status !== null
      ? `${request.method} ${request.path} -> transport failure: ${request.failure} (after HTTP ${request.status})`
      : `${request.method} ${request.path} -> transport failure: ${request.failure}`;
  }
  return `${request.method} ${request.path} -> HTTP ${request.status}`;
}

export function countPriorOriginFailedSends(
  outcomes: readonly PriorSiteSendOutcomeEntry[] | undefined,
): number {
  if (!outcomes?.length) return 0;
  // Collapse multiple outcome rows belonging to one consumed send ID
  // (e.g. an initial failure/uncertain row plus its resolution row) to that
  // send's latest settled outcome.
  const latestOutcomeBySend = new Map<
    string,
    PriorSiteSendOutcomeEntry["outcome"]
  >();
  for (const entry of outcomes) {
    const sendKey = entry.sendCallId
      ? `send:${entry.sendCallId}`
      : entry.idempotencyKey
        ? `send:${entry.idempotencyKey}`
        : entry.preflightId
          ? `preflight:${entry.preflightId}`
          : [
              entry.applicationId ?? "",
              entry.postingUrl ?? "",
              entry.attemptedAt,
            ].join("|");
    const prior = latestOutcomeBySend.get(sendKey);
    if (
      !prior ||
      entry.outcome === "submitted" ||
      (prior === "outcome_uncertain" && entry.outcome === "not_submitted")
    ) {
      latestOutcomeBySend.set(sendKey, entry.outcome);
    }
  }
  let failed = 0;
  for (const outcome of latestOutcomeBySend.values()) {
    if (outcome === "not_submitted") failed += 1;
  }
  return failed;
}

export function pressControls(
  observation: ApplyFormObservation,
): PressControl[] {
  return [
    ...observation.actions,
    ...observation.clickables,
    ...observation.links,
    ...observation.controls,
  ];
}

export function isSameForm(control: PressControl, original: PressControl) {
  // The page read gives fields a scope key. Buttons carry their form index.
  return (
    (!control.scopeKey ||
      !original.scopeKey ||
      control.scopeKey === original.scopeKey) &&
    control.formIndex === original.formIndex &&
    JSON.stringify(control.frame) === JSON.stringify(original.frame)
  );
}

export function isSendControl(control: PressControl, original: PressControl) {
  return (
    isSameForm(control, original) &&
    (control.ref === original.ref ||
      (original.label !== "" && control.label === original.label))
  );
}
