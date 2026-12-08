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

interface ScreenInteractionState {
  frame: EmbeddedFrameStallState;
  submit: SubmitStallState;
}

const MAX_RECENT_EVENTS = 8;
const MAX_ERROR_CHARS = 140;

const STALE_OR_MISSING_CONTROL_PATTERN =
  /stale or missing control|no (?:action|button|control) named|no longer on the page|not attached|detached from the dom|element is not visible|outside of the viewport/iu;

const SUBMIT_CONTROL_LABEL_PATTERN =
  /\b(?:submit|send|apply(?:\s+now)?|finish(?:\s+application)?|complete(?:\s+application)?)\b/iu;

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

/**
 * Tracks factual interaction loop history per screen for two high-waste failure
 * shapes without ever capping, blocking, or vetoing model tool calls (ADR 0079):
 * 1. Repeated pointer/keyboard/screenshot/observe attempts targeting a visible
 *    non-challenge cross-origin or unreadable iframe with 0 readable controls
 *    and 0 DOM/URL progression.
 * 2. Repeated `submit_application` / send-control attempts that fail with stale
 *    or missing control errors or press without URL, step, DOM, or employer
 *    POST progression while the send control remains visible.
 */
export function createInteractionLoopLedger() {
  const byScreen = new Map<string, ScreenInteractionState>();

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
    }
    return state;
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
      const existing = byScreen.get(screen);
      const hasEmbedded = Boolean(
        observation.embeddedFrames?.some((frame) =>
          isNonChallengeInaccessibleEmbeddedFrame(frame, observation),
        ),
      );
      if (!existing && !hasEmbedded) return;
      const state = ensure(screen, observation);
      refreshInaccessibleFrames(state.frame, observation);
      if (state.submit.totalAttempts > 0) {
        state.submit.sendControlStillVisible = hasSendControlVisible(
          observation,
          state.submit.lastControlRef,
          state.submit.lastControlLabel,
        );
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
      if (!hasEmbedded) return;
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
        input.after !== null && input.before.signature === input.after.signature;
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

    clear(screen?: string): void {
      if (screen) byScreen.delete(screen);
      else byScreen.clear();
    },

    fact(screen: string): string {
      const state = byScreen.get(screen);
      if (!state) return "";
      const lines: string[] = [];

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
            ? { waitsOrObservesAfterAttempt: frame.waitsOrObservesAfterAttempt }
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

      return lines.join("\n");
    },
  };
}
