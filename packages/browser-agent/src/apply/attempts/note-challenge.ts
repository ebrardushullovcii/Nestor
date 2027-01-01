import { pushEvent } from "./attempt-history";
import type {
  BrowserPageImage,
  SubmissionActionRequest,
} from "@nestor/contracts";
import {
  redactVerificationText,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import { describeObservedRequests } from "./challenge-requests";
import {
  MAX_SIGNAL_CHARS,
  BROWSER_VERIFICATION_REFUSAL_PATTERN,
  hasVerificationResponseControl,
  hasChallengeBlocker,
  extractChallengePageSignals,
  hasObservationChallengeControl,
} from "./challenge-page";
import type { ChallengeAttemptLedger } from "./challenge-state";
import {
  challengeScreen,
  hasAnyAttempt,
  hasCorroboratedChallenge,
  hasChallengeContext,
  mergeRefusals,
  refreshVisibleChallengeFrames,
  recordPuzzleLoadAndReload,
} from "./challenge-state";
import type { ApplyFormObservation } from "../../page/page-types";

export function noteChallengeScreenshot(
  ledger: ChallengeAttemptLedger,
  screen: string,
  observation: ApplyFormObservation | null,
  frameArg: string | undefined,
  image: BrowserPageImage,
): void {
  const state = challengeScreen(ledger, screen, observation);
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
    pushEvent(state.recentEvents, `screenshot${target}${frameSummary}`);
  }
}

export function noteChallengeWait(
  ledger: ChallengeAttemptLedger,
  beforeScreen: string,
  afterScreen: string,
  milliseconds: number,
  after: ApplyFormObservation | null,
): void {
  const urlChanged = beforeScreen !== afterScreen || after === null;
  const sameScreenAfter = urlChanged ? null : after;
  const existing = ledger.byScreen.get(beforeScreen);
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
  const state = challengeScreen(ledger, beforeScreen, sameScreenAfter);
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
      hasVerificationControl: hasVerificationResponseControl(sameScreenAfter),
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
  pushEvent(state.recentEvents, `wait ${secs}s -> ${status}`);
}

export function noteChallengeObservation(
  ledger: ChallengeAttemptLedger,
  screen: string,
  observation: ApplyFormObservation,
): void {
  const existing = ledger.byScreen.get(screen);
  const preview = existing
    ? null
    : extractChallengePageSignals(observation, false);
  if (!existing && (!preview || preview.refusals.length === 0)) return;
  const state = challengeScreen(ledger, screen, observation);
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
    (hasCorroboratedChallenge(state, observation) && domVisible.length > 0) ||
    (state.framesVerified && visible.length > 0);
}

export function noteChallengeRejection(
  ledger: ChallengeAttemptLedger,
  input: {
    screen: string;
    before: ApplyFormObservation;
    after: ApplyFormObservation | null;
    label: string;
    outcome: "submitted" | "outcome_uncertain" | "not_submitted" | null;
    detail: string;
    requests: readonly SubmissionActionRequest[];
  },
): void {
  if (input.outcome === "submitted") return;
  const existing = ledger.byScreen.get(input.screen);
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
            (req.status === 412 || req.status === 403 || req.status === 429),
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
  const detailRefusal = BROWSER_VERIFICATION_REFUSAL_PATTERN.test(input.detail)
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
  const state = challengeScreen(
    ledger,
    input.screen,
    input.after ?? input.before,
  );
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
    state.recentEvents,
    `submit "${label}" rejected -> ${parts.join("; ") || "verification refused"}`,
  );
}
