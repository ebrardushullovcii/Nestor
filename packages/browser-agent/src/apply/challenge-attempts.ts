import type {
  ApplyWriteResult,
  BrowserPageImage,
  BrowserPointerInput,
  SubmissionActionRequest,
} from "@nestor/contracts";
import {
  redactVerificationText,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import type { ApplyFormObservation } from "./types";

type ScreenshotFrame = BrowserPageImage["frames"][number];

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
  knownFrames: ScreenshotFrame[];
  visibleChallengeFrames: string[];
  hasSeenChallengeRequest: boolean;
  pointerActions: number;
  clickActions: number;
  verifySubmissions: number;
  challengeReloads: number;
  waitsAfterAttempt: number;
  totalWaitMs: number;
  screenshotsAfterAttempt: number;
  challengeStillPresent: boolean;
  pageSignals: string[];
  recentEvents: RecentEvent[];
}

const MAX_RECENT_EVENTS = 8;
const MAX_PAGE_SIGNALS = 4;
const MAX_SIGNAL_CHARS = 180;

const CHALLENGE_SIGNAL_PATTERN =
  /\b(?:captcha|recaptcha|hcaptcha|turnstile|human check|human verification|i['’]?m not a robot|not a robot|verify (?:that )?you are human|verification expired|please try again|try again|multiple correct solutions|check the checkbox again|select all (?:images|squares)|security check|prove you['’]?re human|bot protection|challenge expired)\b/iu;

const RECAPTCHA_FRAME_NAME = /^[ac]-[a-z0-9_-]+$/iu;
const CHALLENGE_FRAME_NAME = /captcha|turnstile|challenge|arkose|datadome/iu;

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
): string[] {
  if (!observation) return [];
  const signals: string[] = [];
  const push = (raw: string) => {
    const cleaned = redactVerificationText(raw).replace(/\s+/gu, " ").trim();
    if (!cleaned || cleaned.length > MAX_SIGNAL_CHARS) return;
    if (!CHALLENGE_SIGNAL_PATTERN.test(cleaned)) return;
    if (signals.some((entry) => entry.toLowerCase() === cleaned.toLowerCase()))
      return;
    signals.push(cleaned);
  };

  if (hasChallengeBlocker(observation) && observation.blocker) {
    push(observation.blocker.summary);
    push(observation.blocker.detail);
  }
  for (const error of observation.validationErrors) {
    push(error);
    if (signals.length >= MAX_PAGE_SIGNALS) return signals;
  }
  for (const line of observation.bodyTextExcerpt.split(/\r?\n/u)) {
    push(line);
    if (signals.length >= MAX_PAGE_SIGNALS) return signals;
  }
  return signals.slice(0, MAX_PAGE_SIGNALS);
}

function isChallengeFrameOrigin(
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

function isVisibleFrame(frame: ScreenshotFrame): frame is ScreenshotFrame & {
  bounds: NonNullable<ScreenshotFrame["bounds"]>;
} {
  return Boolean(
    frame.bounds && frame.bounds.width > 0 && frame.bounds.height > 0,
  );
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
  x: number,
  y: number,
): ScreenshotFrame | null {
  let best: ScreenshotFrame | null = null;
  let bestArea = Infinity;
  for (const frame of frames) {
    if (!isVisibleFrame(frame)) continue;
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
  hasReload: boolean;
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
  const hasReload = classified.some(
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
    hasReload,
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
        knownFrames: [],
        visibleChallengeFrames: [],
        hasSeenChallengeRequest: false,
        pointerActions: 0,
        clickActions: 0,
        verifySubmissions: 0,
        challengeReloads: 0,
        waitsAfterAttempt: 0,
        totalWaitMs: 0,
        screenshotsAfterAttempt: 0,
        challengeStillPresent: false,
        pageSignals: [],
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
    state.waitsAfterAttempt > 0;

  const refreshVisibleChallengeFrames = (
    state: ScreenChallengeState,
    observation: ApplyFormObservation | null,
  ): string[] => {
    const signals = extractChallengePageSignals(observation);
    if (signals.length > 0) state.pageSignals = signals;
    const context = {
      hasVerificationControl: hasVerificationResponseControl(observation),
      hasSeenChallengeRequest: state.hasSeenChallengeRequest,
      hasChallengePageSignal:
        hasChallengeBlocker(observation) || signals.length > 0,
    };
    const visible = state.knownFrames
      .filter(isVisibleFrame)
      .filter((frame) =>
        isChallengeFrameOrigin(frame.origin, frame.name, context),
      )
      .map(formatFrameLabel);
    state.visibleChallengeFrames = visible;
    return visible;
  };

  return {
    recordScreenshot(
      screen: string,
      observation: ApplyFormObservation | null,
      frameArg: string | undefined,
      image: BrowserPageImage,
    ): void {
      const state = ensure(screen, observation);
      state.knownFrames = [...image.frames];
      const signals = extractChallengePageSignals(observation);
      state.pageSignals = signals;
      const visible = refreshVisibleChallengeFrames(state, observation);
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
      after: ApplyFormObservation,
    ): void {
      const state = ensure(beforeScreen, after);
      const requests = result.clickFacts?.requestsAfterClick ?? [];
      const reqInfo = describeObservedRequests(requests);
      if (reqInfo.classified.length > 0) state.hasSeenChallengeRequest = true;

      const signals = extractChallengePageSignals(after);
      const context = {
        hasVerificationControl: hasVerificationResponseControl(after),
        hasSeenChallengeRequest: state.hasSeenChallengeRequest,
        hasChallengePageSignal:
          hasChallengeBlocker(after) || signals.length > 0,
      };
      const hitFrame = findHitFrame(state.knownFrames, input.x, input.y);
      const hitIsChallengeFrame = Boolean(
        hitFrame &&
        isChallengeFrameOrigin(hitFrame.origin, hitFrame.name, context),
      );
      const visibleChallengeFrames = refreshVisibleChallengeFrames(
        state,
        after,
      );
      const challengeActiveOnScreen =
        visibleChallengeFrames.length > 0 ||
        hasChallengeBlocker(after) ||
        signals.length > 0 ||
        hasObservationChallengeControl(after, context) ||
        hasAnyAttempt(state);
      const urlChanged =
        result.clickFacts?.urlChanged === true || beforeScreen !== afterScreen;
      const hitUnrelatedFrame = Boolean(hitFrame && !hitIsChallengeFrame);

      const shouldRecord =
        reqInfo.classified.length > 0 ||
        hitIsChallengeFrame ||
        (challengeActiveOnScreen && !hitUnrelatedFrame && !urlChanged);

      if (!shouldRecord) return;

      state.pointerActions += 1;
      if (reqInfo.hasVerify) state.verifySubmissions += 1;
      if (reqInfo.hasReload) state.challengeReloads += 1;
      state.pageSignals = signals;
      state.challengeStillPresent =
        !urlChanged &&
        (visibleChallengeFrames.length > 0 ||
          hasChallengeBlocker(after) ||
          signals.length > 0 ||
          reqInfo.hasReload ||
          reqInfo.classified.length > 0 ||
          hitIsChallengeFrame);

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
      },
      clickFacts: ApplyWriteResult["clickFacts"] | undefined,
      after: ApplyFormObservation,
    ): void {
      const state = ensure(beforeScreen, after);
      const requests = clickFacts?.requestsAfterClick ?? [];
      const reqInfo = describeObservedRequests(requests);
      if (reqInfo.classified.length > 0) state.hasSeenChallengeRequest = true;

      const signals = extractChallengePageSignals(after);
      const context = {
        hasVerificationControl:
          hasVerificationResponseControl(before) ||
          hasVerificationResponseControl(after),
        hasSeenChallengeRequest: state.hasSeenChallengeRequest,
        hasChallengePageSignal:
          hasChallengeBlocker(before) ||
          hasChallengeBlocker(after) ||
          signals.length > 0,
      };
      const targetIsChallengeFrame = Boolean(
        target.frameOrigin &&
        isChallengeFrameOrigin(target.frameOrigin, undefined, context),
      );
      const targetLabelMatchesChallenge = Boolean(
        target.label && CHALLENGE_SIGNAL_PATTERN.test(target.label),
      );

      if (
        reqInfo.classified.length === 0 &&
        !targetIsChallengeFrame &&
        !targetLabelMatchesChallenge
      ) {
        return;
      }

      const urlChanged =
        clickFacts?.urlChanged === true || beforeScreen !== afterScreen;
      state.clickActions += 1;
      if (reqInfo.hasVerify) state.verifySubmissions += 1;
      if (reqInfo.hasReload) state.challengeReloads += 1;
      state.pageSignals = signals;
      const visible = refreshVisibleChallengeFrames(state, after);
      state.challengeStillPresent =
        !urlChanged &&
        (visible.length > 0 ||
          hasChallengeBlocker(after) ||
          signals.length > 0 ||
          reqInfo.hasReload ||
          targetIsChallengeFrame ||
          targetLabelMatchesChallenge);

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
      after: ApplyFormObservation,
    ): void {
      const existing = byScreen.get(beforeScreen);
      const signals = extractChallengePageSignals(after);
      const challengePresentNow =
        hasChallengeBlocker(after) ||
        signals.length > 0 ||
        Boolean(existing && existing.visibleChallengeFrames.length > 0);
      if (!existing || !hasAnyAttempt(existing)) {
        if (!challengePresentNow) return;
      }
      const state = ensure(beforeScreen, after);
      const urlChanged = beforeScreen !== afterScreen;
      state.waitsAfterAttempt += 1;
      state.totalWaitMs += Math.max(0, Math.round(milliseconds));
      state.pageSignals = signals;
      const visible = refreshVisibleChallengeFrames(state, after);
      state.challengeStillPresent =
        !urlChanged &&
        (visible.length > 0 ||
          hasChallengeBlocker(after) ||
          signals.length > 0);
      const secs = Math.round(milliseconds / 1000);
      const status = urlChanged
        ? "navigated"
        : state.challengeStillPresent
          ? "challenge still present"
          : "challenge not visible";
      pushEvent(state, `wait ${secs}s -> ${status}`);
    },

    recordObservation(screen: string, observation: ApplyFormObservation): void {
      const state = byScreen.get(screen);
      if (!state) return;
      if (observation.url) {
        state.url = sanitizeRecordedUrl(observation.url) ?? state.url;
      }
      const signals = extractChallengePageSignals(observation);
      state.pageSignals = signals;
      state.challengeStillPresent =
        signals.length > 0 ||
        hasChallengeBlocker(observation) ||
        state.visibleChallengeFrames.length > 0;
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
        ...(state.clickActions > 0 ? { clickActions: state.clickActions } : {}),
        ...(state.verifySubmissions > 0
          ? { verifySubmissions: state.verifySubmissions }
          : {}),
        ...(state.challengeReloads > 0
          ? { challengeReloads: state.challengeReloads }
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
        ...(state.visibleChallengeFrames.length > 0
          ? { visibleChallengeFrames: state.visibleChallengeFrames }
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
