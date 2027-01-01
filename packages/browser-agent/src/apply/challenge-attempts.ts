import type {
  ApplyWriteResult,
  BrowserPageImage,
  BrowserPointerInput,
  RawApplyEmbeddedFrame,
  SubmissionActionRequest,
} from "@nestor/contracts";
import {
  redactVerificationText,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import type { ApplyFormObservation } from "./types";

type ScreenshotFrame = BrowserPageImage["frames"][number];
type ViewportBounds = BrowserPageImage["viewport"];

export interface ClassifiedChallengeRequest {
  provider: string;
  kind: "verify" | "reload" | "payload" | "frame" | "check";
  label: string;
}

interface RecentEvent {
  text: string;
  count: number;
}

interface ScreenChallengeState {
  screen: string;
  url: string | null;
  viewport: ViewportBounds | null;
  knownFrames: ScreenshotFrame[];
  framesVerified: boolean;
  domChallengeFrames: string[];
  visibleChallengeFrames: string[];
  hasSeenChallengeRequest: boolean;
  pointerActions: number;
  failedPointerActions: number;
  clickActions: number;
  disabledActionClicks: number;
  verifySubmissions: number;
  puzzlesLoaded: number;
  challengeReloads: number;
  challengeCheckCycles: number;
  challengeResets: number;
  submitRefusals: number;
  waitsAfterAttempt: number;
  totalWaitMs: number;
  screenshotsAfterAttempt: number;
  challengeStillPresent: boolean;
  disabledSubmitOrLoginControls: string[];
  alternativeSignInControls: string[];
  pageSignals: string[];
  browserVerificationRefusals: string[];
  recentEvents: RecentEvent[];
}

const MAX_RECENT_EVENTS = 8;
const MAX_PAGE_SIGNALS = 4;
const MAX_SIGNAL_CHARS = 180;

/** Passive privacy/legal footer boilerplate (e.g. invisible reCAPTCHA v3 badges). */
const PASSIVE_CHALLENGE_FOOTER_PATTERN =
  /\bprotected by (?:re)?captcha\b|\b(?:re)?captcha\b.*\b(?:privacy policy|terms of service)\b|\bhcaptcha\b.*\b(?:privacy policy|terms of service)\b/iu;

/** Unambiguous CAPTCHA / anti-bot challenge wording. */
const CHALLENGE_IDENTITY_PATTERN =
  /\b(?:captcha|recaptcha|hcaptcha|turnstile|human check|human verification|i['’]?m not a robot|not a robot|verify (?:that )?you are human|select all (?:images|squares)|security check|prove you['’]?re human|bot protection)\b/iu;

/** Retry / expiry phrases counted only when challenge context is already active. */
const CHALLENGE_RETRY_SIGNAL_PATTERN =
  /\b(?:verification expired|please try again|try again|multiple correct solutions|check the checkbox again|challenge expired|failed to verify|please complete the (?:security )?(?:check|verification|captcha))\b/iu;

/** Explicit server/browser verification refusal wording (source-generic). */
const BROWSER_VERIFICATION_REFUSAL_PATTERN =
  /\b(?:couldn['’]?t verify your browser|could not verify your browser|unable to verify your browser|(?:browser|security|human|captcha|recaptcha|hcaptcha|turnstile|bot) verification failed|open this page in (?:chrome|a different browser|another browser)|try (?:using |opening (?:this page )?in )?(?:a )?different browser|turn off (?:any )?ad ?blockers?|disable (?:your )?ad ?blockers?|automated (?:traffic|requests?) (?:detected|blocked)|suspicious activity detected)\b/iu;

const RECAPTCHA_FRAME_NAME = /^[ac]-[a-z0-9_-]+$/iu;
const CHALLENGE_FRAME_NAME = /captcha|turnstile|challenge|arkose|datadome/iu;
const SUBMIT_OR_LOGIN_LABEL_PATTERN =
  /\b(?:log\s*in|sign\s*in|submit|apply(?:\s+now)?|continue|next|register|create\s+account)\b/iu;
const ALTERNATIVE_SIGNIN_LABEL_PATTERN =
  /\b(?:(?:sign\s*in|log\s*in)\s+with\s+(?!email\b|password\b|your\s+(?:email|password)\b)\S+|continue\s+with\s+(?:google|microsoft|apple|github|okta|single\s+sign[- ]on|sso\b|passkey\b|oauth\b|federated\b)|single\s+sign[- ]on|\bsso\b|passkey)\b/iu;
const DISABLED_REFUSAL_REASON_PATTERN =
  /\b(?:disabled|not\s+enabled|cannot\s+be\s+(?:clicked|pressed))\b/iu;

function normalizeHost(hostOrOrigin: string | null | undefined): string {
  const raw = hostOrOrigin?.trim();
  if (!raw) return "";
  if (raw.includes("://")) {
    const parsed = URL.parse(raw);
    return parsed?.hostname.toLowerCase() ?? "";
  }
  return raw.replace(/:\d+$/u, "").toLowerCase();
}

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function isDedicatedChallengeHost(host: string): boolean {
  return (
    matchesDomain(host, "recaptcha.net") ||
    matchesDomain(host, "hcaptcha.com") ||
    host === "challenges.cloudflare.com" ||
    matchesDomain(host, "arkoselabs.com") ||
    matchesDomain(host, "funcaptcha.com") ||
    matchesDomain(host, "captcha-delivery.com") ||
    matchesDomain(host, "geetest.com") ||
    matchesDomain(host, "awswaf.com") ||
    matchesDomain(host, "friendlycaptcha.com") ||
    matchesDomain(host, "friendlycaptcha.eu")
  );
}

/**
 * Classifies an already-observed browser network request from a verification
 * provider without blocking or modifying any request.
 */
export function classifyChallengeRequest(
  request: SubmissionActionRequest,
): ClassifiedChallengeRequest | null {
  const host = normalizeHost(request.host);
  const path = request.path.toLowerCase();
  const method = request.method.toUpperCase();
  if (!host) return null;

  if (
    (host === "google.com" ||
      host === "www.google.com" ||
      host === "recaptcha.net" ||
      host === "www.recaptcha.net") &&
    path.startsWith("/recaptcha/")
  ) {
    if (path.includes("/userverify")) {
      return {
        provider: "reCAPTCHA",
        kind: "verify",
        label: "reCAPTCHA userverify",
      };
    }
    if (path.includes("/reload")) {
      return {
        provider: "reCAPTCHA",
        kind: "reload",
        label: "reCAPTCHA reload",
      };
    }
    if (path.includes("/payload")) {
      return {
        provider: "reCAPTCHA",
        kind: "payload",
        label: "reCAPTCHA payload",
      };
    }
    if (path.includes("/replaceimage")) {
      return {
        provider: "reCAPTCHA",
        kind: "check",
        label: "reCAPTCHA tile-replace",
      };
    }
    if (path.includes("/bframe") || path.includes("/anchor")) {
      return {
        provider: "reCAPTCHA",
        kind: "frame",
        label: "reCAPTCHA frame",
      };
    }
    if (method === "POST") {
      return {
        provider: "reCAPTCHA",
        kind: "check",
        label: "reCAPTCHA check",
      };
    }
    return null;
  }

  if (matchesDomain(host, "hcaptcha.com")) {
    if (path.includes("/checkcaptcha")) {
      return {
        provider: "hCaptcha",
        kind: "verify",
        label: "hCaptcha checkcaptcha",
      };
    }
    if (path.includes("/getcaptcha")) {
      return {
        provider: "hCaptcha",
        kind: "reload",
        label: "hCaptcha getcaptcha",
      };
    }
    if (method === "POST") {
      return {
        provider: "hCaptcha",
        kind: "check",
        label: "hCaptcha check",
      };
    }
    return null;
  }

  if (
    (host === "challenges.cloudflare.com" &&
      (path.startsWith("/turnstile/") ||
        path.startsWith("/cdn-cgi/challenge-platform/"))) ||
    path.startsWith("/cdn-cgi/challenge-platform/")
  ) {
    if (path.endsWith(".js") && method === "GET") return null;
    return {
      provider: "Cloudflare",
      kind: "check",
      label: "Cloudflare challenge",
    };
  }

  if (
    matchesDomain(host, "arkoselabs.com") ||
    matchesDomain(host, "funcaptcha.com")
  ) {
    if (path.includes("/verify") || path.includes("/fc/ca")) {
      return {
        provider: "Arkose",
        kind: "verify",
        label: "Arkose verify",
      };
    }
    if (method === "POST") {
      return {
        provider: "Arkose",
        kind: "check",
        label: "Arkose challenge",
      };
    }
    return null;
  }

  if (matchesDomain(host, "captcha-delivery.com")) {
    if (path.includes("/check")) {
      return {
        provider: "DataDome",
        kind: "verify",
        label: "DataDome check",
      };
    }
    if (path.includes("/captcha")) {
      return {
        provider: "DataDome",
        kind: "reload",
        label: "DataDome captcha",
      };
    }
    return {
      provider: "DataDome",
      kind: "check",
      label: "DataDome challenge",
    };
  }

  if (matchesDomain(host, "geetest.com")) {
    if (path.includes("/verify") || path.includes("/ajax")) {
      return {
        provider: "GeeTest",
        kind: "verify",
        label: "GeeTest verify",
      };
    }
    if (path.includes("/get") || path.includes("/refresh")) {
      return {
        provider: "GeeTest",
        kind: "reload",
        label: "GeeTest reload",
      };
    }
    return null;
  }

  if (
    matchesDomain(host, "awswaf.com") &&
    (path.includes("/captcha") ||
      path.includes("/verify") ||
      path.includes("/problem"))
  ) {
    return {
      provider: "AWS WAF",
      kind: path.includes("/verify")
        ? "verify"
        : path.includes("/problem")
          ? "reload"
          : "check",
      label: path.includes("/verify")
        ? "AWS WAF verify"
        : path.includes("/problem")
          ? "AWS WAF problem"
          : "AWS WAF captcha",
    };
  }

  if (
    matchesDomain(host, "friendlycaptcha.com") ||
    matchesDomain(host, "friendlycaptcha.eu")
  ) {
    return {
      provider: "Friendly Captcha",
      kind: "check",
      label: "Friendly Captcha check",
    };
  }

  return null;
}

function hasVerificationResponseControl(
  observation: ApplyFormObservation | null,
): boolean {
  return Boolean(
    observation?.controls.some(
      (control) => control.label === "Site verification response",
    ),
  );
}

function hasChallengeBlocker(
  observation: ApplyFormObservation | null,
): boolean {
  return (
    observation?.blocker?.code === "security_challenge" ||
    observation?.blocker?.code === "browser_blocked"
  );
}

function extractChallengePageSignals(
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

function isVisibleFrame(
  frame: ScreenshotFrame,
  viewport: ViewportBounds | null,
): frame is ScreenshotFrame & {
  bounds: NonNullable<ScreenshotFrame["bounds"]>;
} {
  if (!frame.bounds || frame.bounds.width <= 0 || frame.bounds.height <= 0) {
    return false;
  }
  if (viewport && viewport.width > 0 && viewport.height > 0) {
    const { x, y, width, height } = frame.bounds;
    if (
      x + width <= 0 ||
      y + height <= 0 ||
      x >= viewport.width ||
      y >= viewport.height
    ) {
      return false;
    }
  }
  return true;
}

function formatFrameLabel(frame: ScreenshotFrame): string {
  const origin =
    frame.origin && frame.origin !== "null" ? frame.origin : "opaque-origin";
  const dims =
    frame.bounds && frame.bounds.width > 0 && frame.bounds.height > 0
      ? `, ${Math.round(frame.bounds.width)}x${Math.round(frame.bounds.height)}`
      : "";
  return `${frame.id} (${origin}${dims})`;
}

function findHitFrame(
  frames: readonly ScreenshotFrame[],
  viewport: ViewportBounds | null,
  x: number,
  y: number,
): ScreenshotFrame | null {
  let best: ScreenshotFrame | null = null;
  let bestArea = Infinity;
  for (const frame of frames) {
    if (!isVisibleFrame(frame, viewport)) continue;
    const { x: fx, y: fy, width, height } = frame.bounds;
    if (x < fx || x > fx + width || y < fy || y > fy + height) continue;
    const area = width * height;
    if (area < bestArea) {
      best = frame;
      bestArea = area;
    }
  }
  return best;
}

function describeObservedRequests(
  requests: readonly SubmissionActionRequest[],
): {
  classified: Array<{
    req: SubmissionActionRequest;
    info: ClassifiedChallengeRequest;
  }>;
  hasVerify: boolean;
  hasPuzzleLoad: boolean;
  summary: string;
} {
  const classified: Array<{
    req: SubmissionActionRequest;
    info: ClassifiedChallengeRequest;
  }> = [];
  for (const req of requests) {
    const info = classifyChallengeRequest(req);
    if (info) classified.push({ req, info });
  }
  const hasVerify = classified.some((entry) => entry.info.kind === "verify");
  const hasPuzzleLoad = classified.some(
    (entry) => entry.info.kind === "reload" || entry.info.kind === "payload",
  );
  const parts: string[] = [];
  for (const { req, info } of classified) {
    const status = req.failure
      ? `failed: ${req.failure}`
      : req.status !== null
        ? `${req.status}`
        : "pending";
    const part = `${info.label} (${status})`;
    if (!parts.includes(part)) parts.push(part);
  }
  return {
    classified,
    hasVerify,
    hasPuzzleLoad,
    summary: parts.slice(0, 4).join(", "),
  };
}

function pushEvent(state: ScreenChallengeState, text: string): void {
  const last = state.recentEvents.at(-1);
  if (last && last.text === text) {
    last.count += 1;
    return;
  }
  state.recentEvents.push({ text, count: 1 });
  if (state.recentEvents.length > MAX_RECENT_EVENTS) {
    state.recentEvents.splice(0, state.recentEvents.length - MAX_RECENT_EVENTS);
  }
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

function extractDomChallengeFrames(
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

function extractBlockedAuthControls(observation: ApplyFormObservation | null): {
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

function hasObservationChallengeControl(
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

/**
 * Tracks factual CAPTCHA / anti-bot attempt history per screen so the model
 * retains clear evidence of prior attempts, reloads, waits, and persisting
 * challenges even after older screenshots and page views fold.
 *
 * Strictly ADR 0079 compliant: records facts only, never vetoes or caps actions.
 */
export function createChallengeAttemptLedger() {
  const byScreen = new Map<string, ScreenChallengeState>();

  const ensure = (
    screen: string,
    observation: ApplyFormObservation | null,
  ): ScreenChallengeState => {
    let state = byScreen.get(screen);
    if (!state) {
      state = {
        screen,
        url: sanitizeRecordedUrl(observation?.url),
        viewport: null,
        knownFrames: [],
        framesVerified: false,
        domChallengeFrames: [],
        visibleChallengeFrames: [],
        hasSeenChallengeRequest: false,
        pointerActions: 0,
        failedPointerActions: 0,
        clickActions: 0,
        disabledActionClicks: 0,
        verifySubmissions: 0,
        puzzlesLoaded: 0,
        challengeReloads: 0,
        challengeCheckCycles: 0,
        challengeResets: 0,
        submitRefusals: 0,
        waitsAfterAttempt: 0,
        totalWaitMs: 0,
        screenshotsAfterAttempt: 0,
        challengeStillPresent: false,
        disabledSubmitOrLoginControls: [],
        alternativeSignInControls: [],
        pageSignals: [],
        browserVerificationRefusals: [],
        recentEvents: [],
      };
      byScreen.set(screen, state);
    } else if (observation?.url) {
      state.url = sanitizeRecordedUrl(observation.url) ?? state.url;
    }
    return state;
  };

  const hasAnyAttempt = (state: ScreenChallengeState): boolean =>
    state.pointerActions > 0 ||
    state.clickActions > 0 ||
    state.disabledActionClicks > 0 ||
    state.waitsAfterAttempt > 0 ||
    state.submitRefusals > 0 ||
    state.browserVerificationRefusals.length > 0;

  /**
   * True when an active challenge is corroborated by more than a passive DOM
   * badge iframe (e.g. a screenshot-verified frame, challenge blocker, explicit
   * page identity wording, observed challenge network traffic, or a prior
   * challenge interaction/refusal on this screen).
   */
  const hasCorroboratedChallenge = (
    state: ScreenChallengeState,
    observation: ApplyFormObservation | null,
  ): boolean => {
    const obsCtx = observationChallengeContext(observation);
    return (
      state.hasSeenChallengeRequest ||
      (state.framesVerified && state.visibleChallengeFrames.length > 0) ||
      state.pointerActions > 0 ||
      state.clickActions > 0 ||
      state.submitRefusals > 0 ||
      state.browserVerificationRefusals.length > 0 ||
      obsCtx.hasChallengePageSignal
    );
  };

  const hasChallengeContext = (
    state: ScreenChallengeState,
    observation: ApplyFormObservation | null,
  ): boolean =>
    hasCorroboratedChallenge(state, observation) || hasAnyAttempt(state);

  const mergeRefusals = (
    state: ScreenChallengeState,
    refusals: readonly string[],
  ): void => {
    for (const refusal of refusals) {
      if (
        !state.browserVerificationRefusals.some(
          (entry) => entry.toLowerCase() === refusal.toLowerCase(),
        )
      ) {
        state.browserVerificationRefusals.push(refusal);
        if (state.browserVerificationRefusals.length > MAX_PAGE_SIGNALS) {
          state.browserVerificationRefusals.splice(
            0,
            state.browserVerificationRefusals.length - MAX_PAGE_SIGNALS,
          );
        }
      }
    }
  };

  const refreshVisibleChallengeFrames = (
    state: ScreenChallengeState,
    observation: ApplyFormObservation | null,
  ): {
    visible: string[];
    domVisible: string[];
    signals: string[];
    hasIdentitySignal: boolean;
    refusals: string[];
  } => {
    const extracted = extractChallengePageSignals(
      observation,
      hasChallengeContext(state, observation),
    );
    state.pageSignals = extracted.signals;
    mergeRefusals(state, extracted.refusals);
    const context = {
      hasVerificationControl: hasVerificationResponseControl(observation),
      hasSeenChallengeRequest: state.hasSeenChallengeRequest,
      hasChallengePageSignal:
        hasChallengeBlocker(observation) || extracted.hasIdentitySignal,
    };
    const screenshotVisible = state.knownFrames
      .filter((frame) => isVisibleFrame(frame, state.viewport))
      .filter((frame) =>
        isChallengeFrameOrigin(frame.origin, frame.name, context),
      )
      .map(formatFrameLabel);
    const domVisible = extractDomChallengeFrames(observation, context);
    state.domChallengeFrames = domVisible;
    const visible =
      state.framesVerified && screenshotVisible.length > 0
        ? screenshotVisible
        : domVisible;
    state.visibleChallengeFrames = visible;
    const authControls = extractBlockedAuthControls(observation);
    state.disabledSubmitOrLoginControls =
      authControls.disabledSubmitOrLoginControls;
    state.alternativeSignInControls = authControls.alternativeSignInControls;
    return {
      visible,
      domVisible,
      signals: extracted.signals,
      hasIdentitySignal: extracted.hasIdentitySignal,
      refusals: extracted.refusals,
    };
  };

  const recordPuzzleLoadAndReload = (
    state: ScreenChallengeState,
    reqInfo: {
      classified: Array<{
        req: SubmissionActionRequest;
        info: ClassifiedChallengeRequest;
      }>;
      hasVerify: boolean;
      hasPuzzleLoad: boolean;
    },
    hadPriorAttempt: boolean,
  ): void => {
    if (reqInfo.hasVerify) state.verifySubmissions += 1;
    if (reqInfo.hasPuzzleLoad) {
      const hadPriorPuzzle =
        state.puzzlesLoaded > 0 || state.verifySubmissions > 0;
      state.puzzlesLoaded += 1;
      if (hadPriorPuzzle || reqInfo.hasVerify) {
        state.challengeReloads += 1;
      }
    }
    const hasCheckCycle = reqInfo.classified.some(
      (entry) =>
        entry.info.kind === "check" && entry.info.provider !== "reCAPTCHA",
    );
    if (hasCheckCycle) {
      state.challengeCheckCycles += 1;
      if (state.challengeCheckCycles > 1 || hadPriorAttempt) {
        state.challengeResets += 1;
      }
    }
  };

  return {
    recordScreenshot(
      screen: string,
      observation: ApplyFormObservation | null,
      frameArg: string | undefined,
      image: BrowserPageImage,
    ): void {
      const state = ensure(screen, observation);
      state.viewport = image.viewport;
      state.knownFrames = [...image.frames];
      state.framesVerified = true;
      const { visible, signals } = refreshVisibleChallengeFrames(
        state,
        observation,
      );
      const challengePresent =
        visible.length > 0 ||
        hasChallengeBlocker(observation) ||
        signals.length > 0;
      state.challengeStillPresent = challengePresent;

      if (!hasAnyAttempt(state)) return;
      state.screenshotsAfterAttempt += 1;
      if (challengePresent) {
        const target = frameArg ? ` (${frameArg})` : "";
        const frameSummary = visible.length
          ? `: ${visible.join(", ")} still visible`
          : signals.length
            ? `: ${signals[0]}`
            : ": challenge still present";
        pushEvent(state, `screenshot${target}${frameSummary}`);
      }
    },

    recordPointer(
      beforeScreen: string,
      afterScreen: string,
      input: BrowserPointerInput,
      result: ApplyWriteResult,
      after: ApplyFormObservation | null,
    ): void {
      const urlChanged =
        result.clickFacts?.urlChanged === true ||
        beforeScreen !== afterScreen ||
        after === null;
      const sameScreenAfter = urlChanged ? null : after;
      const state = ensure(beforeScreen, sameScreenAfter);
      const requests = result.clickFacts?.requestsAfterClick ?? [];
      const reqInfo = describeObservedRequests(requests);
      if (reqInfo.classified.length > 0) state.hasSeenChallengeRequest = true;

      const { visible, domVisible, signals, hasIdentitySignal } =
        sameScreenAfter
          ? refreshVisibleChallengeFrames(state, sameScreenAfter)
          : {
              visible: state.visibleChallengeFrames,
              domVisible: state.domChallengeFrames,
              signals: state.pageSignals,
              hasIdentitySignal: false,
            };
      const context = {
        hasVerificationControl: hasVerificationResponseControl(sameScreenAfter),
        hasSeenChallengeRequest: state.hasSeenChallengeRequest,
        hasChallengePageSignal:
          hasChallengeBlocker(sameScreenAfter) || hasIdentitySignal,
      };
      const hitFrame = state.framesVerified
        ? findHitFrame(state.knownFrames, state.viewport, input.x, input.y)
        : null;
      const hitIsChallengeFrame = Boolean(
        hitFrame &&
        isChallengeFrameOrigin(hitFrame.origin, hitFrame.name, context),
      );
      const corroborated = hasCorroboratedChallenge(state, sameScreenAfter);
      const hasUnverifiedDomChallenge = Boolean(
        !state.framesVerified &&
        !urlChanged &&
        domVisible.length > 0 &&
        ((!result.ok &&
          /\b(?:timed?\s*out|timeout|idle)\b/iu.test(result.error)) ||
          corroborated),
      );
      const hasInlineChallenge = Boolean(
        sameScreenAfter &&
        visible.length === 0 &&
        (hasChallengeBlocker(sameScreenAfter) ||
          hasObservationChallengeControl(sameScreenAfter, context)),
      );
      const hitUnrelatedFrame = Boolean(hitFrame && !hitIsChallengeFrame);

      const shouldRecord =
        reqInfo.classified.length > 0 ||
        hitIsChallengeFrame ||
        hasUnverifiedDomChallenge ||
        (hasInlineChallenge && !hitUnrelatedFrame && !urlChanged);

      if (!shouldRecord) return;

      const hadPriorAttempt = hasAnyAttempt(state);
      const hadPriorWaitOnChallenge =
        state.waitsAfterAttempt > 0 && state.challengeStillPresent;
      state.pointerActions += 1;
      if (!result.ok) state.failedPointerActions += 1;
      recordPuzzleLoadAndReload(state, reqInfo, hadPriorAttempt);
      if (
        !urlChanged &&
        hadPriorWaitOnChallenge &&
        reqInfo.classified.length === 0 &&
        (hitIsChallengeFrame || hasUnverifiedDomChallenge || hasInlineChallenge)
      ) {
        state.challengeResets += 1;
      }
      if (urlChanged) {
        state.framesVerified = false;
        state.challengeStillPresent = false;
      } else {
        if (reqInfo.hasVerify && !reqInfo.hasPuzzleLoad) {
          // Submitting verification without a reload may have dismissed the challenge widget.
          state.framesVerified = false;
        }
        state.challengeStillPresent =
          (state.framesVerified && visible.length > 0) ||
          (domVisible.length > 0 &&
            (corroborated || hasUnverifiedDomChallenge)) ||
          hasChallengeBlocker(sameScreenAfter) ||
          signals.length > 0 ||
          reqInfo.hasPuzzleLoad ||
          (reqInfo.classified.length > 0 && !reqInfo.hasVerify) ||
          (state.framesVerified && hitIsChallengeFrame);
      }

      const where = hitFrame
        ? `in ${hitFrame.id} (${hitFrame.origin || "opaque-origin"})`
        : "on page";
      const outcomePart = !result.ok
        ? ` -> failed: ${result.error}`
        : reqInfo.summary
          ? ` -> ${reqInfo.summary}`
          : urlChanged
            ? " -> navigated"
            : "";
      pushEvent(state, `pointer ${input.action} ${where}${outcomePart}`);
    },

    recordClick(
      beforeScreen: string,
      afterScreen: string,
      before: ApplyFormObservation,
      target: {
        ref: string;
        label?: string | undefined;
        frameOrigin?: string | undefined;
        disabled?: boolean | undefined;
      },
      clickFacts: ApplyWriteResult["clickFacts"] | undefined,
      after: ApplyFormObservation | null,
      options?: { refused?: boolean; reason?: string | undefined },
    ): void {
      const urlChanged =
        clickFacts?.urlChanged === true ||
        beforeScreen !== afterScreen ||
        after === null;
      const sameScreenAfter = urlChanged ? null : after;
      const state = ensure(beforeScreen, sameScreenAfter ?? before);
      const requests = clickFacts?.requestsAfterClick ?? [];
      const reqInfo = describeObservedRequests(requests);
      if (reqInfo.classified.length > 0) state.hasSeenChallengeRequest = true;

      if (options?.refused && reqInfo.classified.length === 0) {
        const beforeCorroborated = hasCorroboratedChallenge(state, before);
        const blockedControls = extractBlockedAuthControls(
          sameScreenAfter ?? before,
        );
        const label = target.label?.trim() ?? "";
        const targetMatchesDisabledSubmitOrLogin = Boolean(
          beforeCorroborated &&
          label &&
          SUBMIT_OR_LOGIN_LABEL_PATTERN.test(label) &&
          (target.disabled === true ||
            DISABLED_REFUSAL_REASON_PATTERN.test(options.reason ?? "") ||
            blockedControls.disabledSubmitOrLoginControls.some(
              (entry) => entry.toLowerCase() === label.toLowerCase(),
            )),
        );
        if (!targetMatchesDisabledSubmitOrLogin) return;
        refreshVisibleChallengeFrames(state, sameScreenAfter ?? before);
        state.disabledActionClicks += 1;
        state.challengeStillPresent = true;
        pushEvent(state, `click "${label}" -> refused (control disabled)`);
        return;
      }

      const beforeExtracted = extractChallengePageSignals(
        before,
        hasChallengeContext(state, before),
      );
      const afterInfo = sameScreenAfter
        ? refreshVisibleChallengeFrames(state, sameScreenAfter)
        : {
            visible: state.visibleChallengeFrames,
            domVisible: state.domChallengeFrames,
            signals: state.pageSignals,
            hasIdentitySignal: false,
          };
      const context = {
        hasVerificationControl:
          hasVerificationResponseControl(before) ||
          hasVerificationResponseControl(sameScreenAfter),
        hasSeenChallengeRequest: state.hasSeenChallengeRequest,
        hasChallengePageSignal:
          hasChallengeBlocker(before) ||
          hasChallengeBlocker(sameScreenAfter) ||
          beforeExtracted.hasIdentitySignal ||
          afterInfo.hasIdentitySignal,
      };
      const targetIsChallengeFrame = Boolean(
        target.frameOrigin &&
        isChallengeFrameOrigin(target.frameOrigin, undefined, context),
      );
      const targetLabelMatchesChallenge = Boolean(
        target.label &&
        (CHALLENGE_IDENTITY_PATTERN.test(target.label) ||
          (CHALLENGE_RETRY_SIGNAL_PATTERN.test(target.label) &&
            (state.visibleChallengeFrames.length > 0 ||
              state.hasSeenChallengeRequest ||
              hasAnyAttempt(state) ||
              hasChallengeBlocker(before) ||
              beforeExtracted.hasIdentitySignal))),
      );

      if (
        reqInfo.classified.length === 0 &&
        !targetIsChallengeFrame &&
        !targetLabelMatchesChallenge
      ) {
        return;
      }

      const hadPriorAttempt = hasAnyAttempt(state);
      state.clickActions += 1;
      recordPuzzleLoadAndReload(state, reqInfo, hadPriorAttempt);
      if (urlChanged || (reqInfo.hasVerify && !reqInfo.hasPuzzleLoad)) {
        state.framesVerified = false;
      }
      state.challengeStillPresent =
        !urlChanged &&
        ((state.framesVerified && afterInfo.visible.length > 0) ||
          afterInfo.domVisible.length > 0 ||
          hasChallengeBlocker(sameScreenAfter) ||
          afterInfo.signals.length > 0 ||
          reqInfo.hasPuzzleLoad ||
          (targetIsChallengeFrame && !reqInfo.hasVerify) ||
          (targetLabelMatchesChallenge && !reqInfo.hasVerify));

      const label = target.label?.trim() || target.ref;
      const framePart = target.frameOrigin ? ` (${target.frameOrigin})` : "";
      const outcomePart = reqInfo.summary
        ? ` -> ${reqInfo.summary}`
        : urlChanged
          ? " -> navigated"
          : "";
      pushEvent(state, `click "${label}"${framePart}${outcomePart}`);
    },

    recordWait(
      beforeScreen: string,
      afterScreen: string,
      milliseconds: number,
      after: ApplyFormObservation | null,
    ): void {
      const urlChanged = beforeScreen !== afterScreen || after === null;
      const sameScreenAfter = urlChanged ? null : after;
      const existing = byScreen.get(beforeScreen);
      const extracted = extractChallengePageSignals(
        sameScreenAfter,
        Boolean(existing && hasChallengeContext(existing, sameScreenAfter)),
      );
      const hasVisibleFrameFromScreenshot = Boolean(
        existing &&
        existing.framesVerified &&
        existing.visibleChallengeFrames.length > 0,
      );
      const challengePresentBeforeWait =
        hasChallengeBlocker(sameScreenAfter) ||
        hasVisibleFrameFromScreenshot ||
        (Boolean(existing && hasAnyAttempt(existing)) &&
          extracted.signals.length > 0);
      if (!existing || !hasAnyAttempt(existing)) {
        if (!challengePresentBeforeWait) return;
      }
      const state = ensure(beforeScreen, sameScreenAfter);
      const corroboratedBeforeWait =
        hasCorroboratedChallenge(state, sameScreenAfter) ||
        hasVisibleFrameFromScreenshot;
      state.waitsAfterAttempt += 1;
      state.totalWaitMs += Math.max(0, Math.round(milliseconds));
      state.framesVerified = false;
      let observedStillPresent = false;
      let hadPriorVisibleFrames = false;
      if (urlChanged) {
        state.challengeStillPresent = false;
      } else {
        const { visible, domVisible, signals, hasIdentitySignal } =
          refreshVisibleChallengeFrames(state, sameScreenAfter);
        hadPriorVisibleFrames = visible.length > 0;
        const context = {
          hasVerificationControl:
            hasVerificationResponseControl(sameScreenAfter),
          hasSeenChallengeRequest: state.hasSeenChallengeRequest,
          hasChallengePageSignal:
            hasChallengeBlocker(sameScreenAfter) || hasIdentitySignal,
        };
        observedStillPresent =
          hasChallengeBlocker(sameScreenAfter) ||
          (corroboratedBeforeWait && domVisible.length > 0) ||
          signals.length > 0 ||
          (sameScreenAfter
            ? hasObservationChallengeControl(sameScreenAfter, context)
            : false);
        state.challengeStillPresent = observedStillPresent;
      }
      const secs = Math.round(milliseconds / 1000);
      const status = urlChanged
        ? "navigated"
        : observedStillPresent
          ? "challenge still present"
          : hadPriorVisibleFrames
            ? "recheck screenshot"
            : "challenge not visible";
      pushEvent(state, `wait ${secs}s -> ${status}`);
    },

    invalidateViewport(screen: string): void {
      const state = byScreen.get(screen);
      if (!state) return;
      state.knownFrames = [];
      state.visibleChallengeFrames = [...state.domChallengeFrames];
      state.framesVerified = false;
    },

    recordObservation(screen: string, observation: ApplyFormObservation): void {
      const existing = byScreen.get(screen);
      const preview = existing
        ? null
        : extractChallengePageSignals(observation, false);
      if (!existing && (!preview || preview.refusals.length === 0)) return;
      const state = ensure(screen, observation);
      if (observation.url) {
        state.url = sanitizeRecordedUrl(observation.url) ?? state.url;
      }
      const { visible, domVisible, signals, hasIdentitySignal } =
        refreshVisibleChallengeFrames(state, observation);
      const context = {
        hasVerificationControl: hasVerificationResponseControl(observation),
        hasSeenChallengeRequest: state.hasSeenChallengeRequest,
        hasChallengePageSignal:
          hasChallengeBlocker(observation) || hasIdentitySignal,
      };
      state.challengeStillPresent =
        signals.length > 0 ||
        state.browserVerificationRefusals.length > 0 ||
        hasChallengeBlocker(observation) ||
        hasObservationChallengeControl(observation, context) ||
        (hasCorroboratedChallenge(state, observation) &&
          domVisible.length > 0) ||
        (state.framesVerified && visible.length > 0);
    },

    recordSubmitRejection(input: {
      screen: string;
      before: ApplyFormObservation;
      after: ApplyFormObservation | null;
      label: string;
      outcome: "submitted" | "outcome_uncertain" | "not_submitted" | null;
      detail: string;
      requests: readonly SubmissionActionRequest[];
    }): void {
      if (input.outcome === "submitted") return;
      const existing = byScreen.get(input.screen);
      const reqInfo = describeObservedRequests(input.requests);
      const refusedStatuses = [
        ...new Set(
          input.requests
            .filter(
              (req) =>
                !req.sourceAction &&
                (req.finalSubmit ||
                  ["POST", "PUT", "PATCH", "DELETE"].includes(
                    req.method.toUpperCase(),
                  )) &&
                req.status !== null &&
                (req.status === 412 ||
                  req.status === 403 ||
                  req.status === 429),
            )
            .map((req) => req.status as number),
        ),
      ];
      const afterExtracted = extractChallengePageSignals(
        input.after,
        Boolean(existing) ||
          hasVerificationResponseControl(input.before) ||
          hasVerificationResponseControl(input.after) ||
          reqInfo.classified.length > 0,
      );
      const detailRefusal = BROWSER_VERIFICATION_REFUSAL_PATTERN.test(
        input.detail,
      )
        ? redactVerificationText(input.detail).replace(/\s+/gu, " ").trim()
        : null;
      const hasChallengeEvidence =
        Boolean(existing && hasChallengeContext(existing, input.after)) ||
        hasVerificationResponseControl(input.before) ||
        hasVerificationResponseControl(input.after) ||
        hasChallengeBlocker(input.after) ||
        reqInfo.classified.length > 0 ||
        afterExtracted.refusals.length > 0 ||
        Boolean(detailRefusal);
      if (
        afterExtracted.refusals.length === 0 &&
        !detailRefusal &&
        !(refusedStatuses.length > 0 && hasChallengeEvidence)
      ) {
        return;
      }
      const state = ensure(input.screen, input.after ?? input.before);
      if (reqInfo.classified.length > 0) state.hasSeenChallengeRequest = true;
      const hadPriorAttempt = hasAnyAttempt(state);
      recordPuzzleLoadAndReload(state, reqInfo, hadPriorAttempt);
      if (input.after) {
        refreshVisibleChallengeFrames(state, input.after);
      }
      if (detailRefusal) {
        mergeRefusals(state, [detailRefusal.slice(0, MAX_SIGNAL_CHARS)]);
      }
      state.submitRefusals += 1;
      state.challengeStillPresent = true;
      const label = input.label.trim() || "submit";
      const statusPart =
        refusedStatuses.length > 0 ? `HTTP ${refusedStatuses.join("/")}` : null;
      const refusalPart =
        afterExtracted.refusals[0] ??
        (detailRefusal ? detailRefusal.slice(0, 120) : null);
      const parts = [statusPart, reqInfo.summary || null, refusalPart].filter(
        Boolean,
      );
      pushEvent(
        state,
        `submit "${label}" rejected -> ${parts.join("; ") || "verification refused"}`,
      );
    },

    clear(screen?: string): void {
      if (screen) byScreen.delete(screen);
      else byScreen.clear();
    },

    fact(screen: string): string {
      const state = byScreen.get(screen);
      if (!state || !hasAnyAttempt(state)) return "";
      const data = {
        ...(state.url ? { url: state.url } : {}),
        ...(state.pointerActions > 0
          ? { pointerActions: state.pointerActions }
          : {}),
        ...(state.failedPointerActions > 0
          ? { failedPointerActions: state.failedPointerActions }
          : {}),
        ...(state.clickActions > 0 ? { clickActions: state.clickActions } : {}),
        ...(state.disabledActionClicks > 0
          ? { disabledActionClicks: state.disabledActionClicks }
          : {}),
        ...(state.verifySubmissions > 0
          ? { verifySubmissions: state.verifySubmissions }
          : {}),
        ...(state.puzzlesLoaded > 0
          ? { puzzlesLoaded: state.puzzlesLoaded }
          : {}),
        ...(state.challengeReloads > 0
          ? { challengeReloads: state.challengeReloads }
          : {}),
        ...(state.challengeResets > 0
          ? { challengeResets: state.challengeResets }
          : {}),
        ...(state.submitRefusals > 0
          ? { submitRefusals: state.submitRefusals }
          : {}),
        ...(state.waitsAfterAttempt > 0
          ? {
              waits: state.waitsAfterAttempt,
              totalWaitMs: state.totalWaitMs,
            }
          : {}),
        ...(state.screenshotsAfterAttempt > 0
          ? { screenshotsAfterAttempt: state.screenshotsAfterAttempt }
          : {}),
        challengeStillPresent: state.challengeStillPresent,
        ...(state.framesVerified && state.visibleChallengeFrames.length > 0
          ? { visibleChallengeFrames: state.visibleChallengeFrames }
          : state.domChallengeFrames.length > 0
            ? { challengeFramesInDom: state.domChallengeFrames }
            : {}),
        ...(state.challengeStillPresent &&
        state.disabledSubmitOrLoginControls.length > 0
          ? {
              disabledSubmitOrLoginControls:
                state.disabledSubmitOrLoginControls,
            }
          : {}),
        ...(state.challengeStillPresent &&
        state.alternativeSignInControls.length > 0
          ? { alternativeSignInControls: state.alternativeSignInControls }
          : {}),
        ...(state.browserVerificationRefusals.length > 0
          ? { browserVerificationRefusals: state.browserVerificationRefusals }
          : {}),
        ...(state.pageSignals.length > 0
          ? { pageSignals: state.pageSignals }
          : {}),
        recentEvents: state.recentEvents.map((event) =>
          event.count > 1 ? `${event.text} (x${event.count})` : event.text,
        ),
      };
      return `Challenge / CAPTCHA attempt history on this screen (data): ${JSON.stringify(data)}`;
    },
  };
}
