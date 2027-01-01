import {
  isInView,
  normalizeHost,
  type PlacedFrame,
  type ScreenshotFrame,
  type ViewportBounds,
} from "./attempt-history";
import type {
  RawApplyEmbeddedFrame,
  SubmissionActionRequest,
} from "@nestor/contracts";
import {
  redactVerificationText,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import {
  isChallengeFrameOrigin,
  observationChallengeContext,
} from "./challenge-page";
import type { ApplyFormObservation } from "../../page/page-types";

const MAX_ERROR_CHARS = 140;

export const STALE_OR_MISSING_CONTROL_PATTERN =
  /stale or missing control|no (?:action|button|control) named|no longer on the page|not attached|detached from the dom|element is not visible|outside of the viewport/iu;

export const SUBMIT_CONTROL_LABEL_PATTERN =
  /\b(?:submit|send|apply(?:\s+now)?|finish(?:\s+application)?|complete(?:\s+application)?)\b/iu;

const APPLICATION_RESTRICTION_NOTICE_PATTERN =
  /\b(?:not accepting applications from your (?:current )?location|cannot apply from your (?:current )?location|unable to apply from your (?:current )?location|does not accept applications from your (?:current )?location|due to (?:timezone|time zone|location|relocation|geographic) constraints|not eligible to apply|applications from your (?:country|region|location) are not accepted|must be located in .{1,60} to apply)\b/iu;

const MAX_RESTRICTION_NOTICES = 3;

export function compactText(value: string, maxChars = MAX_ERROR_CHARS): string {
  const clean = redactVerificationText(value).replace(/\s+/gu, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function siteKey(host: string): string {
  if (!host || host === "localhost" || /^[\d.:]+$/u.test(host)) return host;
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  return parts.slice(-2).join(".");
}

function isSameSiteHost(hostA: string, hostB: string): boolean {
  if (!hostA || !hostB) return false;
  return hostA === hostB || siteKey(hostA) === siteKey(hostB);
}

export function isVisibleScreenshotFrame(
  frame: ScreenshotFrame,
  viewport: ViewportBounds | null,
): frame is PlacedFrame {
  if (!frame.bounds || frame.bounds.width < 100 || frame.bounds.height < 80)
    return false;
  return isInView(frame.bounds, viewport);
}

export function isNonChallengeInaccessibleEmbeddedFrame(
  frame: RawApplyEmbeddedFrame,
  observation: ApplyFormObservation | null,
): boolean {
  if (
    isChallengeFrameOrigin(
      frame.origin,
      frame.name,
      observationChallengeContext(observation),
    )
  ) {
    return false;
  }
  const hasZeroReadableFormSurface =
    !frame.readable || (frame.controlCount === 0 && frame.actionCount === 0);
  return (
    hasZeroReadableFormSurface &&
    (frame.crossOrigin || (frame.width >= 150 && frame.height >= 100))
  );
}

export function isNonChallengeCrossOriginScreenshotFrame(
  frame: ScreenshotFrame,
  observation: ApplyFormObservation | null,
): boolean {
  if (
    isChallengeFrameOrigin(
      frame.origin,
      frame.name,
      observationChallengeContext(observation),
    )
  ) {
    return false;
  }
  const pageOrigin = observation?.origin ?? null;
  const frameOrigin = frame.origin?.trim() || "null";
  const crossOrigin =
    frameOrigin === "null" ||
    (pageOrigin !== null && frameOrigin !== pageOrigin);
  if (!crossOrigin) return false;
  const readableControlsInOrigin =
    observation?.controls.filter(
      (control) =>
        control.visible &&
        control.frame?.origin &&
        control.frame.origin === frameOrigin,
    ).length ?? 0;
  return readableControlsInOrigin === 0;
}

export function formatEmbeddedFrameSummary(
  frame: RawApplyEmbeddedFrame,
): string {
  const origin =
    frame.origin && frame.origin !== "null" ? frame.origin : "opaque-origin";
  const status = !frame.readable
    ? "unreadable from DOM"
    : `${frame.controlCount} readable controls, ${frame.actionCount} readable actions`;
  return `${origin} (${frame.crossOrigin ? "cross-origin, " : ""}${frame.width}x${frame.height}, ${status})`;
}

export function formatScreenshotFrameSummary(frame: ScreenshotFrame): string {
  const origin =
    frame.origin && frame.origin !== "null" ? frame.origin : "opaque-origin";
  const dims =
    frame.bounds && frame.bounds.width > 0 && frame.bounds.height > 0
      ? `, ${Math.round(frame.bounds.width)}x${Math.round(frame.bounds.height)}`
      : "";
  return `${frame.id} (${origin}${dims}, 0 readable controls)`;
}

export function visibleFillableControlCount(
  observation: ApplyFormObservation | null,
): number {
  if (!observation) return 0;
  return observation.controls.filter(
    (control) => control.visible && !control.disabled && !control.pageChrome,
  ).length;
}

export function hasSendControlVisible(
  observation: ApplyFormObservation | null,
  ref: string | null,
  label: string | null,
): boolean {
  if (!observation) return false;
  const normalizedLabel = label?.trim().toLowerCase() ?? "";
  const candidates = [...observation.actions, ...observation.clickables];
  return candidates.some((entry) => {
    if (!entry.visible) return false;
    if (ref && entry.ref === ref) return true;
    if (
      normalizedLabel &&
      entry.label.trim().toLowerCase() === normalizedLabel
    ) {
      return true;
    }
    return false;
  });
}

export function summarizeSubmitRequests(
  requests: readonly SubmissionActionRequest[],
  pageOrigin: string | null,
  formOrigin: string | null,
): { employerPostRequests: number; otherRequests: number } {
  const pageHost = normalizeHost(pageOrigin);
  const formHost = normalizeHost(formOrigin);
  let employerPostRequests = 0;
  let otherRequests = 0;
  for (const request of requests) {
    const method = request.method.toUpperCase();
    const isMutation =
      method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    const reqHost = normalizeHost(request.host);
    const sameEmployerSite =
      isSameSiteHost(reqHost, pageHost) || isSameSiteHost(reqHost, formHost);
    if (
      request.finalSubmit === true ||
      (!request.sourceAction && isMutation && sameEmployerSite)
    ) {
      employerPostRequests += 1;
    } else {
      otherRequests += 1;
    }
  }
  return { employerPostRequests, otherRequests };
}

export function sameStep(
  before: ApplyFormObservation | null,
  after: ApplyFormObservation | null,
): boolean {
  if (!before || !after) return false;
  return JSON.stringify(before.step) === JSON.stringify(after.step);
}

export function validationErrorsChanged(
  before: ApplyFormObservation | null,
  after: ApplyFormObservation | null,
): boolean {
  if (!before || !after) return false;
  return (
    JSON.stringify(before.validationErrors) !==
    JSON.stringify(after.validationErrors)
  );
}

export function extractRestrictionNotices(
  observation: ApplyFormObservation | null,
): {
  notices: string[];
  disabledApplyControls: string[];
} {
  if (!observation) return { notices: [], disabledApplyControls: [] };
  const notices: string[] = [];
  const collect = (raw: string) => {
    const clean = compactText(raw, 180);
    if (!clean) return;
    if (!APPLICATION_RESTRICTION_NOTICE_PATTERN.test(clean)) return;
    if (!notices.some((entry) => entry.toLowerCase() === clean.toLowerCase())) {
      notices.push(clean);
    }
  };
  for (const error of observation.validationErrors) collect(error);
  for (const line of observation.bodyTextExcerpt.split(/\r?\n/u)) collect(line);

  const disabledApplyControls = [
    ...observation.actions,
    ...observation.clickables,
  ]
    .filter(
      (entry) =>
        entry.visible &&
        entry.disabled &&
        SUBMIT_CONTROL_LABEL_PATTERN.test(entry.label),
    )
    .map((entry) => entry.label.trim())
    .filter(Boolean);

  return {
    notices: notices.slice(0, MAX_RESTRICTION_NOTICES),
    disabledApplyControls: [...new Set(disabledApplyControls)].slice(0, 4),
  };
}

export function normalizeTrackableUrl(
  raw: string | null | undefined,
): string | null {
  const safe = sanitizeRecordedUrl(raw);
  if (!safe) return null;
  const parsed = URL.parse(safe);
  if (!parsed) return safe;
  return `${parsed.origin}${parsed.pathname}`;
}

export function sameObservationState(
  before: ApplyFormObservation | null,
  after: ApplyFormObservation | null,
): boolean {
  if (!before || !after) return false;
  return (
    before.signature === after.signature &&
    sameStep(before, after) &&
    !validationErrorsChanged(before, after)
  );
}

export function formProgressFingerprint(
  observation: ApplyFormObservation | null,
): string | null {
  if (!observation) return null;
  const controlState = observation.controls
    .filter((control) => !control.pageChrome)
    .map((control) => [
      control.kind,
      control.label.trim().toLowerCase(),
      control.visible ? 1 : 0,
      control.answered ? 1 : 0,
      control.answerUnverified ? 1 : 0,
      control.value,
      control.selectedOptionLabel,
      control.selectedItems ?? [],
      control.checked ? 1 : 0,
      control.invalid ? 1 : 0,
      control.disabled ? 1 : 0,
      control.upload?.fileName ?? "",
      control.upload?.selectedFileName ?? "",
      control.upload?.network ?? "",
      control.upload?.error ?? "",
    ]);
  const uploadState = (observation.uploads ?? []).map((u) => [
    u.fileName,
    u.network,
  ]);
  const actionState = observation.actions
    .filter((action) => action.visible)
    .map((action) => [
      action.label.trim().toLowerCase(),
      action.kind,
      action.disabled ? 1 : 0,
    ]);
  const headings = observation.headings.map((h) =>
    h.text.replace(/\s+/gu, " ").trim().toLowerCase(),
  );
  return JSON.stringify({
    url: normalizeTrackableUrl(observation.url),
    step: observation.step,
    validationErrors: observation.validationErrors,
    blocker: observation.blocker,
    loading: observation.loading,
    headings,
    controls: controlState,
    uploads: uploadState,
    actions: actionState,
  });
}
