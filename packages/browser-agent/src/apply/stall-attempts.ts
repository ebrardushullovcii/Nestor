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
import {
  isChallengeFrameOrigin,
  observationChallengeContext,
} from "./challenge-attempts";
import type { ApplyFormObservation } from "./types";

type ScreenshotFrame = BrowserPageImage["frames"][number];
type ViewportBounds = BrowserPageImage["viewport"];

interface RecentEvent {
  text: string;
  count: number;
}

interface EmbeddedFrameStallState {
  url: string | null;
  viewport: ViewportBounds | null;
  knownScreenshotFrames: ScreenshotFrame[];
  screenshotFramesVerified: boolean;
  domInaccessibleFrames: string[];
  inaccessibleFrames: string[];
  pointerActions: number;
  keyboardActions: number;
  noProgressActions: number;
  screenshotsAfterAttempt: number;
  waitsOrObservesAfterAttempt: number;
  frameStillInaccessible: boolean;
  recentEvents: RecentEvent[];
}

interface SubmitStallState {
  url: string | null;
  lastControlLabel: string | null;
  lastControlRef: string | null;
  totalAttempts: number;
  noProgressPresses: number;
  staleOrMissingErrors: number;
  employerPostRequestsObserved: number;
  otherRequestsObserved: number;
  sendControlStillVisible: boolean;
  recentEvents: RecentEvent[];
}

interface UnresponsiveControlState {
  url: string | null;
  unresponsiveClicks: number;
  failedPointerActions: number;
  noProgressPointerActions: number;
  failedControlActions: number;
  noProgressControlActions: number;
  byTarget: Map<string, number>;
  recentEvents: RecentEvent[];
}

interface ApplicationRestrictionState {
  url: string | null;
  notices: string[];
  disabledApplyControls: string[];
  observationsSeen: number;
}

interface SameScreenStreakState {
  url: string | null;
  visitEpoch: number;
  lastFormFingerprint: string | null;
  recentSignatures: string[];
  streakActions: number;
  waits: number;
  observes: number;
  screenshots: number;
  otherNoProgressActions: number;
  signatureOscillations: number;
  recentEvents: RecentEvent[];
}

interface ScreenInteractionState {
  frame: EmbeddedFrameStallState;
  submit: SubmitStallState;
  controls: UnresponsiveControlState;
  restriction: ApplicationRestrictionState;
  streak: SameScreenStreakState;
}

interface FailedSendEntry {
  sendCallId: string;
  formUrl: string | null;
  currentUrl: string | null;
  evidence: string;
}

interface FailedSendRunState {
  entries: FailedSendEntry[];
  seenIds: Set<string>;
}

interface NavigationRunState {
  lastUrl: string | null;
  visitEpoch: number;
  visitCounts: Map<string, number>;
  recentUrls: string[];
  bouncePairs: Map<string, number>;
  revisitCycles: Map<string, number>;
  detourUrls: Set<string>;
}

const MAX_RECENT_EVENTS = 8;
const MAX_ERROR_CHARS = 140;

const STALE_OR_MISSING_CONTROL_PATTERN =
  /stale or missing control|no (?:action|button|control) named|no longer on the page|not attached|detached from the dom|element is not visible|outside of the viewport/iu;

const SUBMIT_CONTROL_LABEL_PATTERN =
  /\b(?:submit|send|apply(?:\s+now)?|finish(?:\s+application)?|complete(?:\s+application)?)\b/iu;

const APPLICATION_RESTRICTION_NOTICE_PATTERN =
  /\b(?:not accepting applications from your (?:current )?location|cannot apply from your (?:current )?location|unable to apply from your (?:current )?location|does not accept applications from your (?:current )?location|due to (?:timezone|time zone|location|relocation|geographic) constraints|not eligible to apply|applications from your (?:country|region|location) are not accepted|must be located in .{1,60} to apply)\b/iu;

const DETOUR_PATH_PATTERN =
  /\/(?:onboarding|builder|profile|settings|account|wizard|preferences)(?:\/|$)/iu;

const MAX_RESTRICTION_NOTICES = 3;
const MAX_RECENT_URLS = 12;
const MAX_RECENT_SIGNATURES = 6;
const MAX_FAILED_SEND_HISTORY = 6;

function pushEvent(events: RecentEvent[], text: string): void {
  const last = events.at(-1);
  if (last && last.text === text) {
    last.count += 1;
    return;
  }
  events.push({ text, count: 1 });
  if (events.length > MAX_RECENT_EVENTS) {
    events.splice(0, events.length - MAX_RECENT_EVENTS);
  }
}

function compactText(value: string, maxChars = MAX_ERROR_CHARS): string {
  const clean = redactVerificationText(value).replace(/\s+/gu, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function normalizeHost(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return "";
  if (trimmed.includes("://")) {
    return URL.parse(trimmed)?.hostname.toLowerCase() ?? "";
  }
  return trimmed.replace(/:\d+$/u, "").toLowerCase();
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

function isVisibleScreenshotFrame(
  frame: ScreenshotFrame,
  viewport: ViewportBounds | null,
): frame is ScreenshotFrame & {
  bounds: NonNullable<ScreenshotFrame["bounds"]>;
} {
  if (!frame.bounds || frame.bounds.width < 100 || frame.bounds.height < 80) {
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

function findHitScreenshotFrame(
  frames: readonly ScreenshotFrame[],
  viewport: ViewportBounds | null,
  x: number,
  y: number,
): ScreenshotFrame | null {
  let best: ScreenshotFrame | null = null;
  let bestArea = Infinity;
  for (const frame of frames) {
    if (!isVisibleScreenshotFrame(frame, viewport)) continue;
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

function isNonChallengeInaccessibleEmbeddedFrame(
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

function isNonChallengeCrossOriginScreenshotFrame(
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

function formatEmbeddedFrameSummary(frame: RawApplyEmbeddedFrame): string {
  const origin =
    frame.origin && frame.origin !== "null" ? frame.origin : "opaque-origin";
  const status = !frame.readable
    ? "unreadable from DOM"
    : `${frame.controlCount} readable controls, ${frame.actionCount} readable actions`;
  return `${origin} (${frame.crossOrigin ? "cross-origin, " : ""}${frame.width}x${frame.height}, ${status})`;
}

function formatScreenshotFrameSummary(frame: ScreenshotFrame): string {
  const origin =
    frame.origin && frame.origin !== "null" ? frame.origin : "opaque-origin";
  const dims =
    frame.bounds && frame.bounds.width > 0 && frame.bounds.height > 0
      ? `, ${Math.round(frame.bounds.width)}x${Math.round(frame.bounds.height)}`
      : "";
  return `${frame.id} (${origin}${dims}, 0 readable controls)`;
}

function visibleFillableControlCount(
  observation: ApplyFormObservation | null,
): number {
  if (!observation) return 0;
  return observation.controls.filter(
    (control) => control.visible && !control.disabled && !control.pageChrome,
  ).length;
}

function hasSendControlVisible(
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

function summarizeSubmitRequests(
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

function sameStep(
  before: ApplyFormObservation | null,
  after: ApplyFormObservation | null,
): boolean {
  if (!before || !after) return false;
  return JSON.stringify(before.step) === JSON.stringify(after.step);
}

function validationErrorsChanged(
  before: ApplyFormObservation | null,
  after: ApplyFormObservation | null,
): boolean {
  if (!before || !after) return false;
  return (
    JSON.stringify(before.validationErrors) !==
    JSON.stringify(after.validationErrors)
  );
}

function extractRestrictionNotices(observation: ApplyFormObservation | null): {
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

function normalizeTrackableUrl(raw: string | null | undefined): string | null {
  const safe = sanitizeRecordedUrl(raw);
  if (!safe) return null;
  const parsed = URL.parse(safe);
  if (!parsed) return safe;
  return `${parsed.origin}${parsed.pathname}`;
}

function sameObservationState(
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

function formProgressFingerprint(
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

function canonicalCycleKey(urls: readonly string[]): string {
  if (urls.length === 0) return "";
  let minIdx = 0;
  for (let i = 1; i < urls.length; i += 1) {
    if ((urls[i] ?? "") < (urls[minIdx] ?? "")) minIdx = i;
  }
  const rotated = [...urls.slice(minIdx), ...urls.slice(0, minIdx)];
  return `${rotated.join(" -> ")} -> ${rotated[0]}`;
}

/**
 * Tracks factual interaction loop history per screen and across the run without
 * ever capping, blocking, or vetoing model tool calls (ADR 0079):
 * 1. Repeated pointer/keyboard/screenshot/observe attempts targeting a visible
 *    non-challenge cross-origin or unreadable iframe with 0 readable controls.
 * 2. Repeated `submit_application` / send-control attempts with stale/missing
 *    errors or zero DOM/URL/employer POST progression.
 * 3. Repeated unresponsive CTA/control clicks, failed/no-progress pointer
 *    actions, and failing/unchanged checkbox/keyboard control attempts.
 * 4. Explicit on-page application restriction notices paired with disabled
 *    apply/send controls.
 * 5. Run-wide URL revisit loops, two-page bounce cycles, and multi-step
 *    onboarding/profile setup detours.
 */
export function createInteractionLoopLedger() {
  const byScreen = new Map<string, ScreenInteractionState>();
  const navigation: NavigationRunState = {
    lastUrl: null,
    visitEpoch: 0,
    visitCounts: new Map(),
    recentUrls: [],
    bouncePairs: new Map(),
    revisitCycles: new Map(),
    detourUrls: new Set(),
  };
  const failedSends: FailedSendRunState = {
    entries: [],
    seenIds: new Set(),
  };

  const createEmptyStreak = (url: string | null): SameScreenStreakState => ({
    url,
    visitEpoch: navigation.visitEpoch,
    lastFormFingerprint: null,
    recentSignatures: [],
    streakActions: 0,
    waits: 0,
    observes: 0,
    screenshots: 0,
    otherNoProgressActions: 0,
    signatureOscillations: 0,
    recentEvents: [],
  });

  const createEmptyState = (url: string | null): ScreenInteractionState => ({
    frame: {
      url,
      viewport: null,
      knownScreenshotFrames: [],
      screenshotFramesVerified: false,
      domInaccessibleFrames: [],
      inaccessibleFrames: [],
      pointerActions: 0,
      keyboardActions: 0,
      noProgressActions: 0,
      screenshotsAfterAttempt: 0,
      waitsOrObservesAfterAttempt: 0,
      frameStillInaccessible: false,
      recentEvents: [],
    },
    submit: {
      url,
      lastControlLabel: null,
      lastControlRef: null,
      totalAttempts: 0,
      noProgressPresses: 0,
      staleOrMissingErrors: 0,
      employerPostRequestsObserved: 0,
      otherRequestsObserved: 0,
      sendControlStillVisible: false,
      recentEvents: [],
    },
    controls: {
      url,
      unresponsiveClicks: 0,
      failedPointerActions: 0,
      noProgressPointerActions: 0,
      failedControlActions: 0,
      noProgressControlActions: 0,
      byTarget: new Map(),
      recentEvents: [],
    },
    restriction: {
      url,
      notices: [],
      disabledApplyControls: [],
      observationsSeen: 0,
    },
    streak: createEmptyStreak(url),
  });

  const ensure = (
    screen: string,
    observation: ApplyFormObservation | null,
  ): ScreenInteractionState => {
    const safeUrl = sanitizeRecordedUrl(observation?.url) ?? null;
    let state = byScreen.get(screen);
    if (!state) {
      state = createEmptyState(safeUrl);
      byScreen.set(screen, state);
    } else if (safeUrl) {
      state.frame.url = safeUrl;
      state.submit.url = safeUrl;
      state.controls.url = safeUrl;
      state.restriction.url = safeUrl;
      state.streak.url = safeUrl;
    }
    return state;
  };

  const resetStreak = (
    state: ScreenInteractionState,
    observation: ApplyFormObservation | null,
  ): void => {
    const url = sanitizeRecordedUrl(observation?.url) ?? state.streak.url;
    state.streak = createEmptyStreak(url);
    state.streak.lastFormFingerprint = formProgressFingerprint(observation);
    if (observation?.signature) {
      state.streak.recentSignatures.push(observation.signature);
    }
  };

  const rememberSignature = (
    streak: SameScreenStreakState,
    signature: string | undefined,
  ): void => {
    if (!signature) return;
    if (streak.recentSignatures.at(-1) === signature) return;
    streak.recentSignatures.push(signature);
    if (streak.recentSignatures.length > MAX_RECENT_SIGNATURES) {
      streak.recentSignatures.splice(
        0,
        streak.recentSignatures.length - MAX_RECENT_SIGNATURES,
      );
    }
  };

  /**
   * Detect exact same-DOM no-progress OR DOM-jitter/toggle oscillation where
   * form controls, uploads, step, headings, actions, and validation errors did
   * not advance and the observation signature returned to a recently seen value.
   */
  const classifyNoProgress = (
    streak: SameScreenStreakState,
    before: ApplyFormObservation | null,
    after: ApplyFormObservation | null,
  ): { unchanged: boolean; oscillated: boolean } => {
    if (!before || !after) return { unchanged: false, oscillated: false };
    if (sameObservationState(before, after)) {
      rememberSignature(streak, before.signature);
      return { unchanged: true, oscillated: false };
    }
    if (!sameStep(before, after) || validationErrorsChanged(before, after)) {
      return { unchanged: false, oscillated: false };
    }
    const beforeFp = formProgressFingerprint(before);
    const afterFp = formProgressFingerprint(after);
    if (beforeFp !== null && beforeFp === afterFp) {
      rememberSignature(streak, before.signature);
      const oscillated = Boolean(
        after.signature &&
        after.signature !== before.signature &&
        streak.recentSignatures.includes(after.signature),
      );
      rememberSignature(streak, after.signature);
      if (oscillated) {
        return { unchanged: true, oscillated: true };
      }
    }
    return { unchanged: false, oscillated: false };
  };

  const recordNavigationVisit = (url: string | null | undefined): void => {
    const normalized = normalizeTrackableUrl(url);
    if (!normalized) return;
    if (navigation.lastUrl === normalized) return;
    const prev = navigation.lastUrl;
    const prevPrev = navigation.recentUrls.at(-2) ?? null;
    const lastSeenIdx = navigation.recentUrls.lastIndexOf(normalized);
    if (lastSeenIdx !== -1) {
      const cycleLen = navigation.recentUrls.length - lastSeenIdx;
      if (cycleLen >= 3 && cycleLen <= 4) {
        const segment = navigation.recentUrls.slice(lastSeenIdx);
        if (new Set(segment).size === cycleLen) {
          const cycleKey = canonicalCycleKey(segment);
          navigation.revisitCycles.set(
            cycleKey,
            (navigation.revisitCycles.get(cycleKey) ?? 0) + 1,
          );
        }
      }
    }
    navigation.lastUrl = normalized;
    navigation.visitEpoch += 1;
    navigation.visitCounts.set(
      normalized,
      (navigation.visitCounts.get(normalized) ?? 0) + 1,
    );
    navigation.recentUrls.push(normalized);
    if (navigation.recentUrls.length > MAX_RECENT_URLS) {
      navigation.recentUrls.splice(
        0,
        navigation.recentUrls.length - MAX_RECENT_URLS,
      );
    }
    if (prev && prevPrev && prevPrev === normalized && prev !== normalized) {
      const pairKey = [prev, normalized].sort().join(" <-> ");
      navigation.bouncePairs.set(
        pairKey,
        (navigation.bouncePairs.get(pairKey) ?? 0) + 1,
      );
    }
    const pathname = URL.parse(normalized)?.pathname ?? "";
    if (DETOUR_PATH_PATTERN.test(pathname)) {
      navigation.detourUrls.add(normalized);
    }
  };

  const bumpTarget = (
    controls: UnresponsiveControlState,
    targetKey: string,
  ): number => {
    const next = (controls.byTarget.get(targetKey) ?? 0) + 1;
    controls.byTarget.set(targetKey, next);
    return next;
  };

  const refreshInaccessibleFrames = (
    state: EmbeddedFrameStallState,
    observation: ApplyFormObservation | null,
  ): string[] => {
    const fromDom = (observation?.embeddedFrames ?? [])
      .filter((frame) =>
        isNonChallengeInaccessibleEmbeddedFrame(frame, observation),
      )
      .map(formatEmbeddedFrameSummary);
    state.domInaccessibleFrames = fromDom;
    const fromScreenshot = state.screenshotFramesVerified
      ? state.knownScreenshotFrames
          .filter((frame) => isVisibleScreenshotFrame(frame, state.viewport))
          .filter((frame) =>
            isNonChallengeCrossOriginScreenshotFrame(frame, observation),
          )
          .map(formatScreenshotFrameSummary)
      : [];
    const combined = [...new Set([...fromDom, ...fromScreenshot])];
    state.inaccessibleFrames = combined;
    state.frameStillInaccessible = combined.length > 0;
    return combined;
  };

  const hasFrameAttempt = (state: EmbeddedFrameStallState): boolean =>
    state.pointerActions > 0 || state.keyboardActions > 0;

  return {
    recordObservation(screen: string, observation: ApplyFormObservation): void {
      recordNavigationVisit(observation.url);
      const existing = byScreen.get(screen);
      const hasEmbedded = Boolean(
        observation.embeddedFrames?.some((frame) =>
          isNonChallengeInaccessibleEmbeddedFrame(frame, observation),
        ),
      );
      const restriction = extractRestrictionNotices(observation);
      const hasRestriction = restriction.notices.length > 0;
      if (existing) {
        const nextFp = formProgressFingerprint(observation);
        if (
          existing.streak.visitEpoch !== navigation.visitEpoch ||
          (existing.streak.lastFormFingerprint !== null &&
            nextFp !== null &&
            existing.streak.lastFormFingerprint !== nextFp)
        ) {
          resetStreak(existing, observation);
        } else if (existing.streak.lastFormFingerprint === null) {
          existing.streak.lastFormFingerprint = nextFp;
          if (
            existing.streak.recentSignatures.length === 0 &&
            observation.signature
          ) {
            existing.streak.recentSignatures.push(observation.signature);
          }
        }
      }
      if (!existing && !hasEmbedded && !hasRestriction) return;
      const state = ensure(screen, observation);
      if (state.streak.lastFormFingerprint === null) {
        state.streak.lastFormFingerprint = formProgressFingerprint(observation);
        if (
          state.streak.recentSignatures.length === 0 &&
          observation.signature
        ) {
          state.streak.recentSignatures.push(observation.signature);
        }
      }
      refreshInaccessibleFrames(state.frame, observation);
      if (state.submit.totalAttempts > 0) {
        state.submit.sendControlStillVisible = hasSendControlVisible(
          observation,
          state.submit.lastControlRef,
          state.submit.lastControlLabel,
        );
      }
      if (hasRestriction) {
        state.restriction.notices = restriction.notices;
        state.restriction.disabledApplyControls =
          restriction.disabledApplyControls;
        state.restriction.observationsSeen += 1;
      } else {
        state.restriction.notices = [];
        state.restriction.disabledApplyControls = [];
      }
    },

    recordScreenshot(
      screen: string,
      observation: ApplyFormObservation | null,
      frameArg: string | undefined,
      image: BrowserPageImage,
    ): void {
      const state = ensure(screen, observation);
      state.frame.viewport = image.viewport;
      state.frame.knownScreenshotFrames = [...image.frames];
      state.frame.screenshotFramesVerified = true;
      const frames = refreshInaccessibleFrames(state.frame, observation);
      if (hasFrameAttempt(state.frame) && frames.length > 0) {
        state.frame.screenshotsAfterAttempt += 1;
        const target = frameArg ? ` (${frameArg})` : "";
        pushEvent(
          state.frame.recentEvents,
          `screenshot${target} -> ${frames[0]} still has 0 readable controls`,
        );
        return;
      }
      if (state.streak.streakActions > 0) {
        state.streak.screenshots += 1;
        state.streak.streakActions += 1;
        const target = frameArg ? ` (${frameArg})` : "";
        pushEvent(
          state.streak.recentEvents,
          `screenshot${target} -> no form progress`,
        );
      }
    },

    recordPointer(
      beforeScreen: string,
      afterScreen: string,
      before: ApplyFormObservation | null,
      input: BrowserPointerInput,
      result: ApplyWriteResult,
      after: ApplyFormObservation | null,
    ): void {
      const urlChanged =
        result.clickFacts?.urlChanged === true ||
        beforeScreen !== afterScreen ||
        after === null;
      const sameScreenAfter = urlChanged ? null : after;
      const state = ensure(beforeScreen, sameScreenAfter ?? before);
      const framesBefore = refreshInaccessibleFrames(state.frame, before);
      const hitFrame = state.frame.screenshotFramesVerified
        ? findHitScreenshotFrame(
            state.frame.knownScreenshotFrames,
            state.frame.viewport,
            input.x,
            input.y,
          )
        : null;
      const hitIsInaccessibleCrossOrigin = Boolean(
        hitFrame && isNonChallengeCrossOriginScreenshotFrame(hitFrame, before),
      );
      const pageHasZeroFillable = visibleFillableControlCount(before) === 0;
      const relevant = state.frame.screenshotFramesVerified
        ? hitIsInaccessibleCrossOrigin
        : framesBefore.length > 0 && pageHasZeroFillable;
      const hitChallengeFrame = Boolean(
        hitFrame &&
        isChallengeFrameOrigin(
          hitFrame.origin,
          hitFrame.name,
          observationChallengeContext(before),
        ),
      );

      // Even outside cross-origin iframes, record failed or zero-progress
      // pointer actions on the page (skipping challenge frames tracked by
      // challenge-attempts).
      if (!relevant && !hitChallengeFrame && !urlChanged) {
        const { unchanged, oscillated } = classifyNoProgress(
          state.streak,
          before,
          sameScreenAfter,
        );
        if (!result.ok || unchanged) {
          const coords = `${Math.round(input.x)},${Math.round(input.y)}`;
          state.streak.lastFormFingerprint ??= formProgressFingerprint(
            sameScreenAfter ?? before,
          );
          state.streak.otherNoProgressActions += 1;
          state.streak.streakActions += 1;
          if (oscillated) state.streak.signatureOscillations += 1;
          if (!result.ok) {
            state.controls.failedPointerActions += 1;
            bumpTarget(state.controls, `pointer:${input.action}`);
            const evt = `pointer ${input.action} (${coords}) -> failed: ${compactText(result.error)}`;
            pushEvent(state.controls.recentEvents, evt);
            pushEvent(state.streak.recentEvents, evt);
          } else {
            state.controls.noProgressPointerActions += 1;
            bumpTarget(state.controls, `pointer:${input.action}:${coords}`);
            const evt = oscillated
              ? `pointer ${input.action} (${coords}) -> DOM oscillated with no form progress`
              : `pointer ${input.action} (${coords}) -> no URL/step/DOM change`;
            pushEvent(state.controls.recentEvents, evt);
            pushEvent(state.streak.recentEvents, evt);
          }
        }
        return;
      }
      if (!relevant) return;

      if (urlChanged) {
        state.frame.screenshotFramesVerified = false;
        state.frame.frameStillInaccessible = false;
        return;
      }

      const framesAfter = refreshInaccessibleFrames(
        state.frame,
        sameScreenAfter,
      );
      const controlsChanged =
        before !== null &&
        sameScreenAfter !== null &&
        (before.signature !== sameScreenAfter.signature ||
          visibleFillableControlCount(sameScreenAfter) >
            visibleFillableControlCount(before));
      if (controlsChanged && framesAfter.length === 0) {
        state.frame.frameStillInaccessible = false;
        return;
      }

      state.frame.pointerActions += 1;
      if (!controlsChanged) state.frame.noProgressActions += 1;
      const where = hitFrame
        ? `in ${hitFrame.id} (${hitFrame.origin || "opaque-origin"})`
        : framesAfter[0]
          ? `on page with ${framesAfter[0]}`
          : "on page";
      const outcome = !result.ok
        ? `failed: ${compactText(result.error)}`
        : controlsChanged
          ? "DOM changed, frame still unreadable"
          : "no URL/step/DOM control change";
      pushEvent(
        state.frame.recentEvents,
        `pointer ${input.action} ${where} -> ${outcome}`,
      );
    },

    recordKeyboard(
      beforeScreen: string,
      afterScreen: string,
      tool: "type_keys" | "press_key",
      before: ApplyFormObservation | null,
      after: ApplyFormObservation | null,
      ok: boolean,
    ): void {
      const urlChanged = beforeScreen !== afterScreen || after === null;
      const existing = byScreen.get(beforeScreen);
      const hasEmbedded = Boolean(
        before?.embeddedFrames?.some((frame) =>
          isNonChallengeInaccessibleEmbeddedFrame(frame, before),
        ) || existing?.frame.inaccessibleFrames.length,
      );
      if (!hasEmbedded) {
        if (!urlChanged) {
          const state = ensure(beforeScreen, after ?? before);
          const { unchanged, oscillated } = classifyNoProgress(
            state.streak,
            before,
            after,
          );
          if (!ok || unchanged) {
            state.streak.lastFormFingerprint ??= formProgressFingerprint(
              after ?? before,
            );
            state.streak.otherNoProgressActions += 1;
            state.streak.streakActions += 1;
            if (oscillated) state.streak.signatureOscillations += 1;
            if (!ok) {
              state.controls.failedControlActions += 1;
            } else {
              state.controls.noProgressControlActions += 1;
            }
            bumpTarget(state.controls, tool);
            const evt = `${tool} -> ${ok ? (oscillated ? "DOM oscillated with no form progress" : "no URL/step/DOM change") : "failed with no DOM change"}`;
            pushEvent(state.controls.recentEvents, evt);
            pushEvent(state.streak.recentEvents, evt);
          }
        }
        return;
      }
      const state = ensure(beforeScreen, urlChanged ? null : (after ?? before));
      if (urlChanged) {
        state.frame.screenshotFramesVerified = false;
        state.frame.frameStillInaccessible = false;
        return;
      }
      const framesAfter = refreshInaccessibleFrames(state.frame, after);
      if (framesAfter.length === 0) return;
      const domChanged =
        before !== null &&
        after !== null &&
        (before.signature !== after.signature || !sameStep(before, after));
      if (domChanged) return;
      state.frame.keyboardActions += 1;
      state.frame.noProgressActions += 1;
      pushEvent(
        state.frame.recentEvents,
        `${tool} -> ${ok ? "no URL/step/DOM control change" : "failed with no DOM change"}`,
      );
    },

    recordWaitOrObserve(
      beforeScreen: string,
      afterScreen: string,
      kind: "wait" | "observe",
      before: ApplyFormObservation | null,
      after: ApplyFormObservation | null,
    ): void {
      const urlChanged = beforeScreen !== afterScreen || after === null;
      const existing = byScreen.get(beforeScreen);
      if (existing && hasFrameAttempt(existing.frame)) {
        if (urlChanged) {
          existing.frame.screenshotFramesVerified = false;
          existing.frame.frameStillInaccessible = false;
          return;
        }
        const framesAfter = refreshInaccessibleFrames(existing.frame, after);
        if (framesAfter.length > 0) {
          const domChanged =
            before !== null &&
            after !== null &&
            (before.signature !== after.signature || !sameStep(before, after));
          if (!domChanged) {
            existing.frame.waitsOrObservesAfterAttempt += 1;
            pushEvent(
              existing.frame.recentEvents,
              `${kind} -> ${framesAfter[0]} still has 0 readable controls`,
            );
          }
          return;
        }
      }
      if (urlChanged) return;
      const noProgress =
        before === null ||
        after === null ||
        (sameStep(before, after) &&
          !validationErrorsChanged(before, after) &&
          formProgressFingerprint(before) === formProgressFingerprint(after));
      if (!noProgress) return;
      const state = ensure(beforeScreen, after ?? before);
      state.streak.lastFormFingerprint ??= formProgressFingerprint(
        after ?? before,
      );
      if (kind === "wait") state.streak.waits += 1;
      else state.streak.observes += 1;
      state.streak.streakActions += 1;
      pushEvent(
        state.streak.recentEvents,
        `${kind} -> no URL/step/form change`,
      );
    },

    invalidateViewport(screen: string): void {
      const state = byScreen.get(screen);
      if (!state) return;
      state.frame.knownScreenshotFrames = [];
      state.frame.screenshotFramesVerified = false;
      state.frame.inaccessibleFrames = [...state.frame.domInaccessibleFrames];
      state.frame.frameStillInaccessible =
        state.frame.inaccessibleFrames.length > 0;
    },

    recordSubmitAttempt(input: {
      beforeScreen: string;
      afterScreen: string;
      before: ApplyFormObservation;
      after: ApplyFormObservation | null;
      ref: string;
      label: string;
      formOrigin?: string | null | undefined;
      outcome: "submitted" | "outcome_uncertain" | "not_submitted" | null;
      content: string;
      requestsAfterClick?: readonly SubmissionActionRequest[] | undefined;
      sendControlPresent?: boolean | null | undefined;
      browserPressIssued?: boolean | undefined;
    }): void {
      const urlChanged =
        input.beforeScreen !== input.afterScreen ||
        (input.after !== null &&
          sanitizeRecordedUrl(input.before.url) !==
            sanitizeRecordedUrl(input.after.url));
      const stepChanged =
        input.after !== null && !sameStep(input.before, input.after);
      const state = ensure(
        input.beforeScreen,
        urlChanged ? null : (input.after ?? input.before),
      );
      if (input.outcome === "submitted" || urlChanged || stepChanged) {
        state.submit = createEmptyState(
          sanitizeRecordedUrl(input.after?.url ?? input.before.url) ?? null,
        ).submit;
        return;
      }

      // Application-layer preparation failures before any browser press stay
      // in app recovery (ADR 0079), never recorded as stale/missing site controls.
      if (input.browserPressIssued === false) return;

      const submit = state.submit;
      const label = input.label.trim() || input.ref;
      submit.lastControlLabel = label;
      submit.lastControlRef = input.ref;
      submit.totalAttempts += 1;
      submit.sendControlStillVisible =
        input.sendControlPresent ??
        hasSendControlVisible(input.after, input.ref, label);

      const isStaleOrRefused =
        (input.outcome === null || input.outcome === "not_submitted") &&
        STALE_OR_MISSING_CONTROL_PATTERN.test(input.content);

      if (isStaleOrRefused) {
        submit.staleOrMissingErrors += 1;
        pushEvent(
          submit.recentEvents,
          `submit_application ${input.ref} ("${label}") -> ${compactText(input.content)}`,
        );
        return;
      }

      const { employerPostRequests, otherRequests } = summarizeSubmitRequests(
        input.requestsAfterClick ?? [],
        input.before.origin,
        input.formOrigin ?? null,
      );
      submit.employerPostRequestsObserved += employerPostRequests;
      submit.otherRequestsObserved += otherRequests;

      const hasNewValidationError = validationErrorsChanged(
        input.before,
        input.after,
      );
      const signatureUnchanged =
        input.after !== null &&
        input.before.signature === input.after.signature;
      if (hasNewValidationError) {
        pushEvent(
          submit.recentEvents,
          `submit_application ${input.ref} ("${label}") -> validation errors changed`,
        );
        return;
      }
      if (signatureUnchanged && employerPostRequests === 0) {
        submit.noProgressPresses += 1;
        const netPart =
          otherRequests > 0
            ? `0 employer POSTs, ${otherRequests} other ${otherRequests === 1 ? "request" : "requests"}`
            : "0 requests observed";
        pushEvent(
          submit.recentEvents,
          `submit_application ${input.ref} ("${label}") -> no URL/step/DOM progression (${netPart})`,
        );
        return;
      }
      if (signatureUnchanged && employerPostRequests > 0) {
        pushEvent(
          submit.recentEvents,
          `submit_application ${input.ref} ("${label}") -> ${employerPostRequests} employer ${employerPostRequests === 1 ? "POST" : "POSTs"} observed, page DOM unchanged`,
        );
        return;
      }
      if (!signatureUnchanged && submit.sendControlStillVisible) {
        const netPart =
          employerPostRequests > 0
            ? `${employerPostRequests} employer ${employerPostRequests === 1 ? "POST" : "POSTs"}`
            : otherRequests > 0
              ? `0 employer POSTs, ${otherRequests} other ${otherRequests === 1 ? "request" : "requests"}`
              : "0 requests observed";
        pushEvent(
          submit.recentEvents,
          `submit_application ${input.ref} ("${label}") -> DOM changed, send control still visible (${netPart})`,
        );
      }
    },

    recordSubmitRefusal(input: {
      screen: string;
      before: ApplyFormObservation;
      after: ApplyFormObservation | null;
      tool: "submit_application" | "click";
      ref: string;
      label?: string | undefined;
      kind?: string | undefined;
      reason: string;
    }): void {
      const label = input.label?.trim() ?? "";
      const looksLikeSubmit =
        input.tool === "submit_application" ||
        input.kind === "final" ||
        SUBMIT_CONTROL_LABEL_PATTERN.test(label);
      if (!looksLikeSubmit) return;
      if (
        input.tool === "click" &&
        !STALE_OR_MISSING_CONTROL_PATTERN.test(input.reason)
      ) {
        return;
      }
      const state = ensure(input.screen, input.after ?? input.before);
      const submit = state.submit;
      submit.lastControlLabel = label || input.ref;
      submit.lastControlRef = input.ref;
      submit.totalAttempts += 1;
      submit.staleOrMissingErrors += 1;
      submit.sendControlStillVisible = hasSendControlVisible(
        input.after ?? input.before,
        input.ref,
        label || null,
      );
      pushEvent(
        submit.recentEvents,
        `${input.tool} ${input.ref}${label ? ` ("${label}")` : ""} -> ${compactText(input.reason)}`,
      );
    },

    recordClick(input: {
      beforeScreen: string;
      afterScreen: string;
      before: ApplyFormObservation;
      after: ApplyFormObservation | null;
      ref: string;
      label?: string | undefined;
      refused?: boolean | undefined;
      reason?: string | undefined;
      clickFacts?: ApplyWriteResult["clickFacts"] | undefined;
    }): void {
      const urlChanged =
        input.clickFacts?.urlChanged === true ||
        input.beforeScreen !== input.afterScreen ||
        input.after === null ||
        normalizeTrackableUrl(input.before.url) !==
          normalizeTrackableUrl(input.after.url);
      if (urlChanged) return;
      const state = ensure(input.beforeScreen, input.after ?? input.before);
      const { unchanged, oscillated } = classifyNoProgress(
        state.streak,
        input.before,
        input.after,
      );
      if (!input.refused && !unchanged) return;
      const label = input.label?.trim() || input.ref;
      state.controls.unresponsiveClicks += 1;
      bumpTarget(state.controls, `click:${label.toLowerCase()}`);
      state.streak.lastFormFingerprint ??= formProgressFingerprint(
        input.after ?? input.before,
      );
      state.streak.otherNoProgressActions += 1;
      state.streak.streakActions += 1;
      if (oscillated) state.streak.signatureOscillations += 1;
      const outcome = input.refused
        ? `failed: ${compactText(input.reason || "click refused")}`
        : oscillated
          ? `DOM oscillated with no form progress${input.clickFacts?.requestsAfterClick?.length ? ` (${input.clickFacts.requestsAfterClick.length} requests)` : " (0 requests)"}`
          : `no URL/step/DOM change${input.clickFacts?.requestsAfterClick?.length ? ` (${input.clickFacts.requestsAfterClick.length} requests)` : " (0 requests)"}`;
      const evt = `click ${input.ref} ("${label}") -> ${outcome}`;
      pushEvent(state.controls.recentEvents, evt);
      pushEvent(state.streak.recentEvents, evt);
    },

    recordControlAttempt(input: {
      beforeScreen: string;
      afterScreen: string;
      tool: "type" | "select" | "set_checkbox";
      before: ApplyFormObservation;
      after: ApplyFormObservation | null;
      ref: string;
      label?: string | undefined;
      refused: boolean;
      reason?: string | undefined;
    }): void {
      const urlChanged =
        input.beforeScreen !== input.afterScreen || input.after === null;
      if (urlChanged) return;
      const state = ensure(input.beforeScreen, input.after ?? input.before);
      const { unchanged, oscillated } = classifyNoProgress(
        state.streak,
        input.before,
        input.after,
      );
      if (!input.refused && !unchanged) return;
      const label = input.label?.trim() || input.ref;
      if (input.refused) {
        state.controls.failedControlActions += 1;
      } else {
        state.controls.noProgressControlActions += 1;
      }
      bumpTarget(state.controls, `${input.tool}:${label.toLowerCase()}`);
      state.streak.lastFormFingerprint ??= formProgressFingerprint(
        input.after ?? input.before,
      );
      state.streak.otherNoProgressActions += 1;
      state.streak.streakActions += 1;
      if (oscillated) state.streak.signatureOscillations += 1;
      const evt = `${input.tool} ${input.ref} ("${label}") -> ${input.refused ? compactText(input.reason || "refused") : oscillated ? "DOM oscillated with no form progress" : "value/DOM unchanged"}`;
      pushEvent(state.controls.recentEvents, evt);
      pushEvent(state.streak.recentEvents, evt);
    },

    recordFailedSendOutcome(input: {
      sendCallId: string;
      formUrl?: string | null | undefined;
      currentUrl?: string | null | undefined;
      evidence?: string | undefined;
    }): void {
      const id = input.sendCallId.trim();
      if (!id || failedSends.seenIds.has(id)) return;
      failedSends.seenIds.add(id);
      failedSends.entries.push({
        sendCallId: id,
        formUrl: normalizeTrackableUrl(input.formUrl),
        currentUrl: normalizeTrackableUrl(input.currentUrl),
        evidence: compactText(input.evidence ?? "", 180),
      });
      if (failedSends.entries.length > MAX_FAILED_SEND_HISTORY) {
        failedSends.entries.splice(
          0,
          failedSends.entries.length - MAX_FAILED_SEND_HISTORY,
        );
      }
    },

    clear(screen?: string): void {
      if (screen) {
        byScreen.delete(screen);
      } else {
        byScreen.clear();
        navigation.lastUrl = null;
        navigation.visitEpoch = 0;
        navigation.visitCounts.clear();
        navigation.recentUrls = [];
        navigation.bouncePairs.clear();
        navigation.revisitCycles.clear();
        navigation.detourUrls.clear();
        failedSends.entries = [];
        failedSends.seenIds.clear();
      }
    },

    fact(screen: string): string {
      const state = byScreen.get(screen);
      const lines: string[] = [];

      if (state) {
        const frame = state.frame;
        if (
          frame.frameStillInaccessible &&
          frame.inaccessibleFrames.length > 0 &&
          (frame.noProgressActions >= 2 ||
            (hasFrameAttempt(frame) &&
              (frame.screenshotsAfterAttempt >= 1 ||
                frame.waitsOrObservesAfterAttempt >= 1)))
        ) {
          const data = {
            ...(frame.url ? { url: frame.url } : {}),
            inaccessibleFrames: frame.inaccessibleFrames,
            ...(frame.pointerActions > 0
              ? { pointerActions: frame.pointerActions }
              : {}),
            ...(frame.keyboardActions > 0
              ? { keyboardActions: frame.keyboardActions }
              : {}),
            noProgressActions: frame.noProgressActions,
            ...(frame.screenshotsAfterAttempt > 0
              ? { screenshotsAfterAttempt: frame.screenshotsAfterAttempt }
              : {}),
            ...(frame.waitsOrObservesAfterAttempt > 0
              ? {
                  waitsOrObservesAfterAttempt:
                    frame.waitsOrObservesAfterAttempt,
                }
              : {}),
            recentEvents: frame.recentEvents.map((event) =>
              event.count > 1 ? `${event.text} (x${event.count})` : event.text,
            ),
          };
          lines.push(
            `Cross-origin embedded frame interaction history on this screen (data): ${JSON.stringify(data)}`,
          );
        }

        const submit = state.submit;
        if (
          submit.staleOrMissingErrors + submit.noProgressPresses >= 2 &&
          submit.totalAttempts >= 2
        ) {
          const data = {
            ...(submit.url ? { url: submit.url } : {}),
            ...(submit.lastControlLabel
              ? { controlLabel: submit.lastControlLabel }
              : {}),
            totalAttempts: submit.totalAttempts,
            ...(submit.noProgressPresses > 0
              ? { noProgressPresses: submit.noProgressPresses }
              : {}),
            ...(submit.staleOrMissingErrors > 0
              ? { staleOrMissingErrors: submit.staleOrMissingErrors }
              : {}),
            employerPostRequestsObserved: submit.employerPostRequestsObserved,
            ...(submit.otherRequestsObserved > 0
              ? { otherRequestsObserved: submit.otherRequestsObserved }
              : {}),
            sendControlStillVisible: submit.sendControlStillVisible,
            recentEvents: submit.recentEvents.map((event) =>
              event.count > 1 ? `${event.text} (x${event.count})` : event.text,
            ),
          };
          lines.push(
            `Submit / send-control attempt history on this screen (data): ${JSON.stringify(data)}`,
          );
        }

        const controls = state.controls;
        const maxSameTarget = Math.max(0, ...controls.byTarget.values());
        const totalNoProgress =
          controls.unresponsiveClicks +
          controls.failedPointerActions +
          controls.noProgressPointerActions +
          controls.failedControlActions +
          controls.noProgressControlActions;
        if (
          controls.unresponsiveClicks >= 2 ||
          controls.failedPointerActions >= 2 ||
          controls.failedControlActions >= 2 ||
          maxSameTarget >= 2 ||
          totalNoProgress >= 3
        ) {
          const data = {
            ...(controls.url ? { url: controls.url } : {}),
            ...(controls.unresponsiveClicks > 0
              ? { unresponsiveClicks: controls.unresponsiveClicks }
              : {}),
            ...(controls.failedPointerActions > 0
              ? { failedPointerActions: controls.failedPointerActions }
              : {}),
            ...(controls.noProgressPointerActions > 0
              ? { noProgressPointerActions: controls.noProgressPointerActions }
              : {}),
            ...(controls.failedControlActions > 0
              ? { failedControlActions: controls.failedControlActions }
              : {}),
            ...(controls.noProgressControlActions > 0
              ? { noProgressControlActions: controls.noProgressControlActions }
              : {}),
            recentEvents: controls.recentEvents.map((event) =>
              event.count > 1 ? `${event.text} (x${event.count})` : event.text,
            ),
          };
          lines.push(
            `Control history on this screen (unchanged can mean the value was already set): ${JSON.stringify(data)}`,
          );
        }

        const restriction = state.restriction;
        if (
          restriction.notices.length > 0 &&
          (restriction.disabledApplyControls.length > 0 ||
            restriction.observationsSeen >= 2)
        ) {
          const data = {
            ...(restriction.url ? { url: restriction.url } : {}),
            notices: restriction.notices,
            ...(restriction.disabledApplyControls.length > 0
              ? { disabledApplyControls: restriction.disabledApplyControls }
              : {}),
            observationsSeen: restriction.observationsSeen,
          };
          lines.push(
            `Observed application restriction on this screen (data): ${JSON.stringify(data)}`,
          );
        }

        const streak = state.streak;
        if (
          streak.streakActions >= 4 ||
          streak.waits + streak.observes >= 3 ||
          (streak.signatureOscillations >= 2 && streak.streakActions >= 3)
        ) {
          const data = {
            ...(streak.url ? { url: streak.url } : {}),
            consecutiveNoProgressActions: streak.streakActions,
            ...(streak.waits > 0 ? { waits: streak.waits } : {}),
            ...(streak.observes > 0 ? { observes: streak.observes } : {}),
            ...(streak.screenshots > 0
              ? { screenshots: streak.screenshots }
              : {}),
            ...(streak.otherNoProgressActions > 0
              ? { otherNoProgressActions: streak.otherNoProgressActions }
              : {}),
            ...(streak.signatureOscillations > 0
              ? { signatureOscillations: streak.signatureOscillations }
              : {}),
            recentEvents: streak.recentEvents.map((event) =>
              event.count > 1 ? `${event.text} (x${event.count})` : event.text,
            ),
          };
          lines.push(
            `Same-screen no-progress streak on this screen (data): ${JSON.stringify(data)}`,
          );
        }
      }

      const currentUrl =
        normalizeTrackableUrl(state?.controls.url ?? navigation.lastUrl) ??
        null;
      const currentVisits = currentUrl
        ? (navigation.visitCounts.get(currentUrl) ?? 0)
        : 0;
      const repeatedBounces = [...navigation.bouncePairs.entries()]
        .filter(([, count]) => count >= 2)
        .map(([pair, count]) => `${pair} (x${count})`);
      const allMultiHopCycles = [...navigation.revisitCycles.entries()].map(
        ([cycle, count]) => (count > 1 ? `${cycle} (x${count})` : cycle),
      );
      const repeatedMultiHopCycles = [...navigation.revisitCycles.entries()]
        .filter(([, count]) => count >= 2)
        .map(([cycle, count]) => `${cycle} (x${count})`);
      const detourCount = navigation.detourUrls.size;
      const failedFormUrls = [
        ...new Set(
          failedSends.entries
            .map((entry) => entry.formUrl)
            .filter((url): url is string => Boolean(url)),
        ),
      ];
      const revisitingFailedFormUrl = Boolean(
        currentUrl && failedFormUrls.includes(currentUrl),
      );
      const hasCycle =
        repeatedBounces.length > 0 || allMultiHopCycles.length > 0;
      if (
        failedSends.entries.length >= 2 ||
        (failedSends.entries.length >= 1 &&
          (revisitingFailedFormUrl || hasCycle))
      ) {
        const data = {
          failedSendAttempts: failedSends.entries.length,
          ...(revisitingFailedFormUrl ? { revisitingFailedFormUrl: true } : {}),
          ...(failedFormUrls.length > 0 ? { failedFormUrls } : {}),
          recentFailures: failedSends.entries.slice(-4).map((entry) => ({
            sendCallId: entry.sendCallId,
            ...(entry.formUrl ? { formUrl: entry.formUrl } : {}),
            ...(entry.evidence ? { evidence: entry.evidence } : {}),
          })),
        };
        lines.push(
          `Failed submit history in this run (data): ${JSON.stringify(data)}`,
        );
      }
      if (
        currentVisits >= 3 ||
        repeatedBounces.length > 0 ||
        repeatedMultiHopCycles.length > 0 ||
        detourCount >= 3 ||
        (failedSends.entries.length > 0 && allMultiHopCycles.length > 0)
      ) {
        const data = {
          ...(currentUrl
            ? { currentUrl, currentUrlVisits: currentVisits }
            : {}),
          ...(repeatedBounces.length > 0
            ? { bounceCycles: repeatedBounces }
            : {}),
          ...(allMultiHopCycles.length > 0
            ? { revisitCycles: allMultiHopCycles }
            : {}),
          ...(detourCount >= 3
            ? {
                onboardingOrProfileDetourPages: detourCount,
                detourUrls: [...navigation.detourUrls].slice(-5),
              }
            : {}),
          recentPath: navigation.recentUrls.slice(-6),
        };
        lines.push(
          `Navigation revisit / detour history in this run (data): ${JSON.stringify(data)}`,
        );
      }

      return lines.join("\n");
    },
  };
}
