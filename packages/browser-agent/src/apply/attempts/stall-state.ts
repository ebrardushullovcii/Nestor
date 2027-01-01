import type {
  RecentEvent,
  ScreenshotFrame,
  ViewportBounds,
} from "./attempt-history";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { ApplyFormObservation } from "../types";
import {
  sameStep,
  validationErrorsChanged,
  normalizeTrackableUrl,
  sameObservationState,
  formProgressFingerprint,
} from "./stall-page";

export interface EmbeddedFrameStallState {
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

export interface ScreenInteractionState {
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

const DETOUR_PATH_PATTERN =
  /\/(?:onboarding|builder|profile|settings|account|wizard|preferences)(?:\/|$)/iu;

const MAX_RECENT_URLS = 12;

const MAX_RECENT_SIGNATURES = 6;

export const MAX_FAILED_SEND_HISTORY = 6;

function canonicalCycleKey(urls: readonly string[]): string {
  if (urls.length === 0) return "";
  let minIdx = 0;
  for (let i = 1; i < urls.length; i += 1) {
    if ((urls[i] ?? "") < (urls[minIdx] ?? "")) minIdx = i;
  }
  const rotated = [...urls.slice(minIdx), ...urls.slice(0, minIdx)];
  return `${rotated.join(" -> ")} -> ${rotated[0]}`;
}

/** What was tried without the page getting any further: per screen, and across the whole run. */
export class InteractionLoopLedger {
  readonly byScreen = new Map<string, ScreenInteractionState>();
  readonly navigation: NavigationRunState = {
    lastUrl: null,
    visitEpoch: 0,
    visitCounts: new Map(),
    recentUrls: [],
    bouncePairs: new Map(),
    revisitCycles: new Map(),
    detourUrls: new Set(),
  };
  readonly failedSends: FailedSendRunState = {
    entries: [],
    seenIds: new Set(),
  };
}

export function createEmptyStreak(
  ledger: InteractionLoopLedger,
  url: string | null,
): SameScreenStreakState {
  return {
    url,
    visitEpoch: ledger.navigation.visitEpoch,
    lastFormFingerprint: null,
    recentSignatures: [],
    streakActions: 0,
    waits: 0,
    observes: 0,
    screenshots: 0,
    otherNoProgressActions: 0,
    signatureOscillations: 0,
    recentEvents: [],
  };
}

export function createEmptyState(
  ledger: InteractionLoopLedger,
  url: string | null,
): ScreenInteractionState {
  return {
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
    streak: createEmptyStreak(ledger, url),
  };
}

export function ensure(
  ledger: InteractionLoopLedger,
  screen: string,
  observation: ApplyFormObservation | null,
): ScreenInteractionState {
  const safeUrl = sanitizeRecordedUrl(observation?.url) ?? null;
  let state = ledger.byScreen.get(screen);
  if (!state) {
    state = createEmptyState(ledger, safeUrl);
    ledger.byScreen.set(screen, state);
  } else if (safeUrl) {
    state.frame.url = safeUrl;
    state.submit.url = safeUrl;
    state.controls.url = safeUrl;
    state.restriction.url = safeUrl;
    state.streak.url = safeUrl;
  }
  return state;
}

export function resetStreak(
  ledger: InteractionLoopLedger,
  state: ScreenInteractionState,
  observation: ApplyFormObservation | null,
): void {
  const url = sanitizeRecordedUrl(observation?.url) ?? state.streak.url;
  state.streak = createEmptyStreak(ledger, url);
  state.streak.lastFormFingerprint = formProgressFingerprint(observation);
  if (observation?.signature) {
    state.streak.recentSignatures.push(observation.signature);
  }
}

export function rememberSignature(
  streak: SameScreenStreakState,
  signature: string | undefined,
): void {
  if (!signature) return;
  if (streak.recentSignatures.at(-1) === signature) return;
  streak.recentSignatures.push(signature);
  if (streak.recentSignatures.length > MAX_RECENT_SIGNATURES) {
    streak.recentSignatures.splice(
      0,
      streak.recentSignatures.length - MAX_RECENT_SIGNATURES,
    );
  }
}

/**
 * Detect exact same-DOM no-progress OR DOM-jitter/toggle oscillation where
 * form controls, uploads, step, headings, actions, and validation errors did
 * not advance and the observation signature returned to a recently seen value.
 */
export function classifyNoProgress(
  streak: SameScreenStreakState,
  before: ApplyFormObservation | null,
  after: ApplyFormObservation | null,
): { unchanged: boolean; oscillated: boolean } {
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
}

export function recordNavigationVisit(
  ledger: InteractionLoopLedger,
  url: string | null | undefined,
): void {
  const normalized = normalizeTrackableUrl(url);
  if (!normalized) return;
  if (ledger.navigation.lastUrl === normalized) return;
  const prev = ledger.navigation.lastUrl;
  const prevPrev = ledger.navigation.recentUrls.at(-2) ?? null;
  const lastSeenIdx = ledger.navigation.recentUrls.lastIndexOf(normalized);
  if (lastSeenIdx !== -1) {
    const cycleLen = ledger.navigation.recentUrls.length - lastSeenIdx;
    if (cycleLen >= 3 && cycleLen <= 4) {
      const segment = ledger.navigation.recentUrls.slice(lastSeenIdx);
      if (new Set(segment).size === cycleLen) {
        const cycleKey = canonicalCycleKey(segment);
        ledger.navigation.revisitCycles.set(
          cycleKey,
          (ledger.navigation.revisitCycles.get(cycleKey) ?? 0) + 1,
        );
      }
    }
  }
  ledger.navigation.lastUrl = normalized;
  ledger.navigation.visitEpoch += 1;
  ledger.navigation.visitCounts.set(
    normalized,
    (ledger.navigation.visitCounts.get(normalized) ?? 0) + 1,
  );
  ledger.navigation.recentUrls.push(normalized);
  if (ledger.navigation.recentUrls.length > MAX_RECENT_URLS) {
    ledger.navigation.recentUrls.splice(
      0,
      ledger.navigation.recentUrls.length - MAX_RECENT_URLS,
    );
  }
  if (prev && prevPrev && prevPrev === normalized && prev !== normalized) {
    const pairKey = [prev, normalized].sort().join(" <-> ");
    ledger.navigation.bouncePairs.set(
      pairKey,
      (ledger.navigation.bouncePairs.get(pairKey) ?? 0) + 1,
    );
  }
  const pathname = URL.parse(normalized)?.pathname ?? "";
  if (DETOUR_PATH_PATTERN.test(pathname)) {
    ledger.navigation.detourUrls.add(normalized);
  }
}

export function bumpTarget(
  controls: UnresponsiveControlState,
  targetKey: string,
): number {
  const next = (controls.byTarget.get(targetKey) ?? 0) + 1;
  controls.byTarget.set(targetKey, next);
  return next;
}

export function hasFrameAttempt(state: EmbeddedFrameStallState): boolean {
  return state.pointerActions > 0 || state.keyboardActions > 0;
}

export function forgetStallViewport(
  ledger: InteractionLoopLedger,
  screen: string,
): void {
  const state = ledger.byScreen.get(screen);
  if (!state) return;
  state.frame.knownScreenshotFrames = [];
  state.frame.screenshotFramesVerified = false;
  state.frame.inaccessibleFrames = [...state.frame.domInaccessibleFrames];
  state.frame.frameStillInaccessible =
    state.frame.inaccessibleFrames.length > 0;
}

export function clearStalls(
  ledger: InteractionLoopLedger,
  screen?: string,
): void {
  if (screen) {
    ledger.byScreen.delete(screen);
  } else {
    ledger.byScreen.clear();
    ledger.navigation.lastUrl = null;
    ledger.navigation.visitEpoch = 0;
    ledger.navigation.visitCounts.clear();
    ledger.navigation.recentUrls = [];
    ledger.navigation.bouncePairs.clear();
    ledger.navigation.revisitCycles.clear();
    ledger.navigation.detourUrls.clear();
    ledger.failedSends.entries = [];
    ledger.failedSends.seenIds.clear();
  }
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
export function createInteractionLoopLedger(): InteractionLoopLedger {
  return new InteractionLoopLedger();
}
