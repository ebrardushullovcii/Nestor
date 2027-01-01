import { frameAt, pushEvent } from "./attempt-history";
import type { ApplyWriteResult, BrowserPointerInput } from "@nestor/contracts";
import { describeObservedRequests } from "./challenge-requests";
import {
  CHALLENGE_IDENTITY_PATTERN,
  CHALLENGE_RETRY_SIGNAL_PATTERN,
  SUBMIT_OR_LOGIN_LABEL_PATTERN,
  DISABLED_REFUSAL_REASON_PATTERN,
  hasVerificationResponseControl,
  hasChallengeBlocker,
  extractChallengePageSignals,
  isChallengeFrameOrigin,
  isVisibleFrame,
  extractBlockedAuthControls,
  hasObservationChallengeControl,
} from "./challenge-page";
import {
  type ChallengeAttemptLedger,
  challengeScreen,
  hasAnyAttempt,
  hasCorroboratedChallenge,
  hasChallengeContext,
  refreshVisibleChallengeFrames,
  recordPuzzleLoadAndReload,
} from "./challenge-state";
import type { ApplyFormObservation } from "../../page/page-types";

export function noteChallengePointer(
  ledger: ChallengeAttemptLedger,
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
  const state = challengeScreen(ledger, beforeScreen, sameScreenAfter);
  const requests = result.clickFacts?.requestsAfterClick ?? [];
  const reqInfo = describeObservedRequests(requests);
  if (reqInfo.classified.length > 0) state.hasSeenChallengeRequest = true;

  const { visible, domVisible, signals, hasIdentitySignal } = sameScreenAfter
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
    ? frameAt(
        state.knownFrames,
        state.viewport,
        { x: input.x, y: input.y },
        isVisibleFrame,
      )
    : null;
  const hitIsChallengeFrame = Boolean(
    hitFrame && isChallengeFrameOrigin(hitFrame.origin, hitFrame.name, context),
  );
  const corroborated = hasCorroboratedChallenge(state, sameScreenAfter);
  const hasUnverifiedDomChallenge = Boolean(
    !state.framesVerified &&
    !urlChanged &&
    domVisible.length > 0 &&
    ((!result.ok && /\b(?:timed?\s*out|timeout|idle)\b/iu.test(result.error)) ||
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
      (domVisible.length > 0 && (corroborated || hasUnverifiedDomChallenge)) ||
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
  pushEvent(
    state.recentEvents,
    `pointer ${input.action} ${where}${outcomePart}`,
  );
}

export function noteChallengeClick(
  ledger: ChallengeAttemptLedger,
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
  const state = challengeScreen(
    ledger,
    beforeScreen,
    sameScreenAfter ?? before,
  );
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
    pushEvent(
      state.recentEvents,
      `click "${label}" -> refused (control disabled)`,
    );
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
  pushEvent(state.recentEvents, `click "${label}"${framePart}${outcomePart}`);
}
