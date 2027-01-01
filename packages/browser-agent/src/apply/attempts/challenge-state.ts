import {
  eventTexts,
  type RecentEvent,
  type ScreenshotFrame,
  type ViewportBounds,
} from "./attempt-history";
import type { SubmissionActionRequest } from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { ClassifiedChallengeRequest } from "./challenge-requests";
import {
  MAX_PAGE_SIGNALS,
  hasVerificationResponseControl,
  hasChallengeBlocker,
  extractChallengePageSignals,
  observationChallengeContext,
  isChallengeFrameOrigin,
  isVisibleFrame,
  formatFrameLabel,
  extractDomChallengeFrames,
  extractBlockedAuthControls,
} from "./challenge-page";
import type { ApplyFormObservation } from "../../page/page-types";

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

/** What each screen's human check was shown, what was tried on it, and how it answered. */
export class ChallengeAttemptLedger {
  readonly byScreen = new Map<string, ScreenChallengeState>();
}

export function challengeScreen(
  ledger: ChallengeAttemptLedger,
  screen: string,
  observation: ApplyFormObservation | null,
): ScreenChallengeState {
  let state = ledger.byScreen.get(screen);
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
    ledger.byScreen.set(screen, state);
  } else if (observation?.url) {
    state.url = sanitizeRecordedUrl(observation.url) ?? state.url;
  }
  return state;
}

export function hasAnyAttempt(state: ScreenChallengeState): boolean {
  return (
    state.pointerActions > 0 ||
    state.clickActions > 0 ||
    state.disabledActionClicks > 0 ||
    state.waitsAfterAttempt > 0 ||
    state.submitRefusals > 0 ||
    state.browserVerificationRefusals.length > 0
  );
}

/**
 * True when an active challenge is corroborated by more than a passive DOM
 * badge iframe (e.g. a screenshot-verified frame, challenge blocker, explicit
 * page identity wording, observed challenge network traffic, or a prior
 * challenge interaction/refusal on this screen).
 */
export function hasCorroboratedChallenge(
  state: ScreenChallengeState,
  observation: ApplyFormObservation | null,
): boolean {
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
}

export function hasChallengeContext(
  state: ScreenChallengeState,
  observation: ApplyFormObservation | null,
): boolean {
  return hasCorroboratedChallenge(state, observation) || hasAnyAttempt(state);
}

export function mergeRefusals(
  state: ScreenChallengeState,
  refusals: readonly string[],
): void {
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
}

export function refreshVisibleChallengeFrames(
  state: ScreenChallengeState,
  observation: ApplyFormObservation | null,
): {
  visible: string[];
  domVisible: string[];
  signals: string[];
  hasIdentitySignal: boolean;
  refusals: string[];
} {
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
}

export function recordPuzzleLoadAndReload(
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
): void {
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
}

export function forgetChallengeViewport(
  ledger: ChallengeAttemptLedger,
  screen: string,
): void {
  const state = ledger.byScreen.get(screen);
  if (!state) return;
  state.knownFrames = [];
  state.visibleChallengeFrames = [...state.domChallengeFrames];
  state.framesVerified = false;
}

export function clearChallenges(
  ledger: ChallengeAttemptLedger,
  screen?: string,
): void {
  if (screen) ledger.byScreen.delete(screen);
  else ledger.byScreen.clear();
}

export function challengeFact(
  ledger: ChallengeAttemptLedger,
  screen: string,
): string {
  const state = ledger.byScreen.get(screen);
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
    ...(state.puzzlesLoaded > 0 ? { puzzlesLoaded: state.puzzlesLoaded } : {}),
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
          disabledSubmitOrLoginControls: state.disabledSubmitOrLoginControls,
        }
      : {}),
    ...(state.challengeStillPresent &&
    state.alternativeSignInControls.length > 0
      ? { alternativeSignInControls: state.alternativeSignInControls }
      : {}),
    ...(state.browserVerificationRefusals.length > 0
      ? { browserVerificationRefusals: state.browserVerificationRefusals }
      : {}),
    ...(state.pageSignals.length > 0 ? { pageSignals: state.pageSignals } : {}),
    recentEvents: eventTexts(state.recentEvents),
  };
  return `Challenge / CAPTCHA attempt history on this screen (data): ${JSON.stringify(data)}`;
}

/**
 * Tracks factual CAPTCHA / anti-bot attempt history per screen so the model
 * retains clear evidence of prior attempts, reloads, waits, and persisting
 * challenges even after older screenshots and page views fold.
 *
 * Strictly ADR 0079 compliant: records facts only, never vetoes or caps actions.
 */
export function createChallengeAttemptLedger(): ChallengeAttemptLedger {
  return new ChallengeAttemptLedger();
}
