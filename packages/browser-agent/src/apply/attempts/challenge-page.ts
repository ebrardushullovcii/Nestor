import {
  isInView,
  normalizeHost,
  type PlacedFrame,
  type ScreenshotFrame,
  type ViewportBounds,
} from "./attempt-history";
import type { RawApplyEmbeddedFrame } from "@nestor/contracts";
import { redactVerificationText } from "@nestor/core/run-trace";
import { isDedicatedChallengeHost } from "./challenge-requests";
import type { ApplyFormObservation } from "../../page/page-types";

export const MAX_PAGE_SIGNALS = 4;

export const MAX_SIGNAL_CHARS = 180;

/** Passive privacy/legal footer boilerplate (e.g. invisible reCAPTCHA v3 badges). */
const PASSIVE_CHALLENGE_FOOTER_PATTERN =
  /\bprotected by (?:re)?captcha\b|\b(?:re)?captcha\b.*\b(?:privacy policy|terms of service)\b|\bhcaptcha\b.*\b(?:privacy policy|terms of service)\b/iu;

/** Unambiguous CAPTCHA / anti-bot challenge wording. */
export const CHALLENGE_IDENTITY_PATTERN =
  /\b(?:captcha|recaptcha|hcaptcha|turnstile|human check|human verification|i['’]?m not a robot|not a robot|verify (?:that )?you are human|select all (?:images|squares)|security check|prove you['’]?re human|bot protection)\b/iu;

/** Retry / expiry phrases counted only when challenge context is already active. */
export const CHALLENGE_RETRY_SIGNAL_PATTERN =
  /\b(?:verification expired|please try again|try again|multiple correct solutions|check the checkbox again|challenge expired|failed to verify|please complete the (?:security )?(?:check|verification|captcha))\b/iu;

/** Explicit server/browser verification refusal wording (source-generic). */
export const BROWSER_VERIFICATION_REFUSAL_PATTERN =
  /\b(?:couldn['’]?t verify your browser|could not verify your browser|unable to verify your browser|(?:browser|security|human|captcha|recaptcha|hcaptcha|turnstile|bot) verification failed|open this page in (?:chrome|a different browser|another browser)|try (?:using |opening (?:this page )?in )?(?:a )?different browser|turn off (?:any )?ad ?blockers?|disable (?:your )?ad ?blockers?|automated (?:traffic|requests?) (?:detected|blocked)|suspicious activity detected)\b/iu;

const RECAPTCHA_FRAME_NAME = /^[ac]-[a-z0-9_-]+$/iu;

const CHALLENGE_FRAME_NAME = /captcha|turnstile|challenge|arkose|datadome/iu;

export const SUBMIT_OR_LOGIN_LABEL_PATTERN =
  /\b(?:log\s*in|sign\s*in|submit|apply(?:\s+now)?|continue|next|register|create\s+account)\b/iu;

const ALTERNATIVE_SIGNIN_LABEL_PATTERN =
  /\b(?:(?:sign\s*in|log\s*in)\s+with\s+(?!email\b|password\b|your\s+(?:email|password)\b)\S+|continue\s+with\s+(?:google|microsoft|apple|github|okta|single\s+sign[- ]on|sso\b|passkey\b|oauth\b|federated\b)|single\s+sign[- ]on|\bsso\b|passkey)\b/iu;

export const DISABLED_REFUSAL_REASON_PATTERN =
  /\b(?:disabled|not\s+enabled|cannot\s+be\s+(?:clicked|pressed))\b/iu;

export function hasVerificationResponseControl(
  observation: ApplyFormObservation | null,
): boolean {
  return Boolean(
    observation?.controls.some(
      (control) => control.label === "Site verification response",
    ),
  );
}

export function hasChallengeBlocker(
  observation: ApplyFormObservation | null,
): boolean {
  return (
    observation?.blocker?.code === "security_challenge" ||
    observation?.blocker?.code === "browser_blocked"
  );
}

export function extractChallengePageSignals(
  observation: ApplyFormObservation | null,
  includeRetrySignals: boolean,
): {
  signals: string[];
  hasIdentitySignal: boolean;
  refusals: string[];
} {
  if (!observation) {
    return { signals: [], hasIdentitySignal: false, refusals: [] };
  }
  const identityLines: string[] = [];
  const retryLines: string[] = [];
  const refusalLines: string[] = [];

  const classifyLine = (raw: string) => {
    const cleaned = redactVerificationText(raw).replace(/\s+/gu, " ").trim();
    if (!cleaned || cleaned.length > MAX_SIGNAL_CHARS) return;
    if (PASSIVE_CHALLENGE_FOOTER_PATTERN.test(cleaned)) return;
    if (BROWSER_VERIFICATION_REFUSAL_PATTERN.test(cleaned)) {
      if (
        !refusalLines.some((e) => e.toLowerCase() === cleaned.toLowerCase())
      ) {
        refusalLines.push(cleaned);
      }
      if (
        !identityLines.some((e) => e.toLowerCase() === cleaned.toLowerCase())
      ) {
        identityLines.push(cleaned);
      }
      return;
    }
    if (CHALLENGE_IDENTITY_PATTERN.test(cleaned)) {
      if (
        !identityLines.some((e) => e.toLowerCase() === cleaned.toLowerCase())
      ) {
        identityLines.push(cleaned);
      }
      return;
    }
    if (CHALLENGE_RETRY_SIGNAL_PATTERN.test(cleaned)) {
      if (!retryLines.some((e) => e.toLowerCase() === cleaned.toLowerCase())) {
        retryLines.push(cleaned);
      }
    }
  };

  if (hasChallengeBlocker(observation) && observation.blocker) {
    classifyLine(observation.blocker.summary);
    classifyLine(observation.blocker.detail);
  }
  for (const error of observation.validationErrors) {
    classifyLine(error);
  }
  for (const line of observation.bodyTextExcerpt.split(/\r?\n/u)) {
    classifyLine(line);
  }

  const hasIdentitySignal = identityLines.length > 0;
  const allowRetry = includeRetrySignals || hasIdentitySignal;
  const signals: string[] = [];
  // Surface browser-verification refusals and retry/expiry messages first when
  // challenge context exists, followed by explicit challenge labels.
  for (const line of [
    ...refusalLines,
    ...(allowRetry ? retryLines : []),
    ...identityLines,
  ]) {
    if (signals.some((entry) => entry.toLowerCase() === line.toLowerCase())) {
      continue;
    }
    signals.push(line);
    if (signals.length >= MAX_PAGE_SIGNALS) break;
  }
  return {
    signals,
    hasIdentitySignal,
    refusals: refusalLines.slice(0, MAX_PAGE_SIGNALS),
  };
}

export function observationChallengeContext(
  observation: ApplyFormObservation | null,
): {
  hasVerificationControl: boolean;
  hasSeenChallengeRequest: boolean;
  hasChallengePageSignal: boolean;
} {
  return {
    hasVerificationControl: hasVerificationResponseControl(observation),
    hasSeenChallengeRequest: false,
    hasChallengePageSignal:
      hasChallengeBlocker(observation) ||
      extractChallengePageSignals(observation, false).hasIdentitySignal,
  };
}

export function isChallengeFrameOrigin(
  origin: string | null | undefined,
  frameName: string | undefined,
  context: {
    hasVerificationControl: boolean;
    hasSeenChallengeRequest: boolean;
    hasChallengePageSignal: boolean;
  },
): boolean {
  const host = normalizeHost(origin);
  if (host && isDedicatedChallengeHost(host)) return true;
  if (frameName && CHALLENGE_FRAME_NAME.test(frameName)) return true;
  if (
    (host === "google.com" || host === "www.google.com") &&
    ((frameName && RECAPTCHA_FRAME_NAME.test(frameName)) ||
      context.hasVerificationControl ||
      context.hasSeenChallengeRequest ||
      context.hasChallengePageSignal)
  ) {
    return true;
  }
  return false;
}

export function isVisibleFrame(
  frame: ScreenshotFrame,
  viewport: ViewportBounds | null,
): frame is PlacedFrame {
  if (!frame.bounds || frame.bounds.width <= 0 || frame.bounds.height <= 0)
    return false;
  return isInView(frame.bounds, viewport);
}

export function formatFrameLabel(frame: ScreenshotFrame): string {
  const origin =
    frame.origin && frame.origin !== "null" ? frame.origin : "opaque-origin";
  const dims =
    frame.bounds && frame.bounds.width > 0 && frame.bounds.height > 0
      ? `, ${Math.round(frame.bounds.width)}x${Math.round(frame.bounds.height)}`
      : "";
  return `${frame.id} (${origin}${dims})`;
}

function formatDomChallengeFrame(frame: RawApplyEmbeddedFrame): string {
  const origin =
    frame.origin && frame.origin !== "null" ? frame.origin : "opaque-origin";
  const dims =
    frame.width > 0 && frame.height > 0
      ? `, ${Math.round(frame.width)}x${Math.round(frame.height)}`
      : "";
  const namePart = frame.name?.trim() ? ` [${frame.name.trim()}]` : "";
  return `embedded${namePart} (${origin}${dims})`;
}

export function extractDomChallengeFrames(
  observation: ApplyFormObservation | null,
  context: {
    hasVerificationControl: boolean;
    hasSeenChallengeRequest: boolean;
    hasChallengePageSignal: boolean;
  },
): string[] {
  if (!observation?.embeddedFrames?.length) return [];
  return observation.embeddedFrames
    .filter(
      (frame) =>
        frame.width >= 20 &&
        frame.height >= 20 &&
        isChallengeFrameOrigin(frame.origin, frame.name, context),
    )
    .map(formatDomChallengeFrame);
}

export function extractBlockedAuthControls(
  observation: ApplyFormObservation | null,
): {
  disabledSubmitOrLoginControls: string[];
  alternativeSignInControls: string[];
} {
  if (!observation) {
    return {
      disabledSubmitOrLoginControls: [],
      alternativeSignInControls: [],
    };
  }
  const disabledSubmitOrLoginControls = [
    ...observation.actions,
    ...observation.clickables,
  ]
    .filter(
      (entry) =>
        entry.visible &&
        entry.disabled &&
        SUBMIT_OR_LOGIN_LABEL_PATTERN.test(entry.label),
    )
    .map((entry) => entry.label.trim())
    .filter(Boolean);

  const alternativeSignInControls = [
    ...observation.actions,
    ...observation.clickables,
    ...observation.links,
  ]
    .filter(
      (entry) =>
        entry.visible &&
        !("disabled" in entry && entry.disabled) &&
        ALTERNATIVE_SIGNIN_LABEL_PATTERN.test(entry.label),
    )
    .map((entry) => entry.label.trim())
    .filter(Boolean);

  return {
    disabledSubmitOrLoginControls: [
      ...new Set(disabledSubmitOrLoginControls),
    ].slice(0, 4),
    alternativeSignInControls: [...new Set(alternativeSignInControls)].slice(
      0,
      4,
    ),
  };
}

export function hasObservationChallengeControl(
  observation: ApplyFormObservation,
  context: {
    hasVerificationControl: boolean;
    hasSeenChallengeRequest: boolean;
    hasChallengePageSignal: boolean;
  },
): boolean {
  const entries = [
    ...observation.controls,
    ...observation.actions,
    ...observation.clickables,
  ];
  return entries.some(
    (entry) =>
      entry.visible &&
      entry.frame &&
      isChallengeFrameOrigin(entry.frame.origin, undefined, context),
  );
}
