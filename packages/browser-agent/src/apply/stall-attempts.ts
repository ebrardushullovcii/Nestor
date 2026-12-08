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

interface ScreenInteractionState {
  frame: EmbeddedFrameStallState;
  submit: SubmitStallState;
  controls: UnresponsiveControlState;
  restriction: ApplicationRestrictionState;
}

interface NavigationRunState {
  lastUrl: string | null;
  visitCounts: Map<string, number>;
  recentUrls: string[];
  bouncePairs: Map<string, number>;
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
const MAX_RECENT_URLS = 10;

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
    visitCounts: new Map(),
    recentUrls: [],
    bouncePairs: new Map(),
    detourUrls: new Set(),
  };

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
    }
    return state;
  };

  const recordNavigationVisit = (url: string | null | undefined): void => {
    const normalized = normalizeTrackableUrl(url);
    if (!normalized) return;
    if (navigation.lastUrl === normalized) return;
    const prev = navigation.lastUrl;
    const prevPrev = navigation.recentUrls.at(-2) ?? null;
    navigation.lastUrl = normalized;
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
      if (!existing && !hasEmbedded && !hasRestriction) return;
      const state = ensure(screen, observation);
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
      if (!hasFrameAttempt(state.frame) || frames.length === 0) return;
      state.frame.screenshotsAfterAttempt += 1;
      const target = frameArg ? ` (${frameArg})` : "";
      pushEvent(
        state.frame.recentEvents,
        `screenshot${target} -> ${frames[0]} still has 0 readable controls`,
      );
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
        const unchanged = sameObservationState(before, sameScreenAfter);
        if (!result.ok || unchanged) {
          const coords = `${Math.round(input.x)},${Math.round(input.y)}`;
          if (!result.ok) {
            state.controls.failedPointerActions += 1;
            bumpTarget(state.controls, `pointer:${input.action}`);
            pushEvent(
              state.controls.recentEvents,
              `pointer ${input.action} (${coords}) -> failed: ${compactText(result.error)}`,
            );
          } else {
            state.controls.noProgressPointerActions += 1;
            bumpTarget(state.controls, `pointer:${input.action}:${coords}`);
            pushEvent(
              state.controls.recentEvents,
              `pointer ${input.action} (${coords}) -> no URL/step/DOM change`,
            );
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
        if (!urlChanged && (!ok || sameObservationState(before, after))) {
          const state = ensure(beforeScreen, after ?? before);
          if (!ok) {
            state.controls.failedControlActions += 1;
          } else {
            state.controls.noProgressControlActions += 1;
          }
          bumpTarget(state.controls, tool);
          pushEvent(
            state.controls.recentEvents,
            `${tool} -> ${ok ? "no URL/step/DOM change" : "failed with no DOM change"}`,
          );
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
      const existing = byScreen.get(beforeScreen);
      if (!existing || !hasFrameAttempt(existing.frame)) return;
      const urlChanged = beforeScreen !== afterScreen || after === null;
      if (urlChanged) {
        existing.frame.screenshotFramesVerified = false;
        existing.frame.frameStillInaccessible = false;
        return;
      }
      const framesAfter = refreshInaccessibleFrames(existing.frame, after);
      if (framesAfter.length === 0) return;
      const domChanged =
        before !== null &&
        after !== null &&
        (before.signature !== after.signature || !sameStep(before, after));
      if (domChanged) return;
      existing.frame.waitsOrObservesAfterAttempt += 1;
      pushEvent(
        existing.frame.recentEvents,
        `${kind} -> ${framesAfter[0]} still has 0 readable controls`,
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
      const unchanged = sameObservationState(input.before, input.after);
      if (!input.refused && !unchanged) return;
      const state = ensure(input.beforeScreen, input.after ?? input.before);
      const label = input.label?.trim() || input.ref;
      state.controls.unresponsiveClicks += 1;
      bumpTarget(state.controls, `click:${label.toLowerCase()}`);
      const outcome = input.refused
        ? `failed: ${compactText(input.reason || "click refused")}`
        : `no URL/step/DOM change${input.clickFacts?.requestsAfterClick?.length ? ` (${input.clickFacts.requestsAfterClick.length} requests)` : " (0 requests)"}`;
      pushEvent(
        state.controls.recentEvents,
        `click ${input.ref} ("${label}") -> ${outcome}`,
      );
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
      const unchanged = sameObservationState(input.before, input.after);
      if (!input.refused && !unchanged) return;
      const state = ensure(input.beforeScreen, input.after ?? input.before);
      const label = input.label?.trim() || input.ref;
      if (input.refused) {
        state.controls.failedControlActions += 1;
      } else {
        state.controls.noProgressControlActions += 1;
      }
      bumpTarget(state.controls, `${input.tool}:${label.toLowerCase()}`);
      pushEvent(
        state.controls.recentEvents,
        `${input.tool} ${input.ref} ("${label}") -> ${input.refused ? compactText(input.reason || "refused") : "value/DOM unchanged"}`,
      );
    },

    clear(screen?: string): void {
      if (screen) {
        byScreen.delete(screen);
      } else {
        byScreen.clear();
        navigation.lastUrl = null;
        navigation.visitCounts.clear();
        navigation.recentUrls = [];
        navigation.bouncePairs.clear();
        navigation.detourUrls.clear();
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
            `Unresponsive control / interaction history on this screen (data): ${JSON.stringify(data)}`,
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
      const detourCount = navigation.detourUrls.size;
      if (
        currentVisits >= 3 ||
        repeatedBounces.length > 0 ||
        detourCount >= 3
      ) {
        const data = {
          ...(currentUrl
            ? { currentUrl, currentUrlVisits: currentVisits }
            : {}),
          ...(repeatedBounces.length > 0
            ? { bounceCycles: repeatedBounces }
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
