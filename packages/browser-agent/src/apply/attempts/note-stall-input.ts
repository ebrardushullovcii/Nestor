import { frameAt, pushEvent } from "./attempt-history";
import type {
  ApplyWriteResult,
  BrowserPageImage,
  BrowserPointerInput,
} from "@nestor/contracts";
import {
  isChallengeFrameOrigin,
  observationChallengeContext,
} from "./challenge-page";
import type { InteractionLoopLedger } from "./stall-state";
import {
  type EmbeddedFrameStallState,
  ensure,
  resetStreak,
  classifyNoProgress,
  recordNavigationVisit,
  bumpTarget,
  hasFrameAttempt,
} from "./stall-state";
import {
  compactText,
  isVisibleScreenshotFrame,
  isNonChallengeInaccessibleEmbeddedFrame,
  isNonChallengeCrossOriginScreenshotFrame,
  formatEmbeddedFrameSummary,
  formatScreenshotFrameSummary,
  visibleFillableControlCount,
  hasSendControlVisible,
  sameStep,
  validationErrorsChanged,
  extractRestrictionNotices,
  formProgressFingerprint,
} from "./stall-page";
import type { ApplyFormObservation } from "../../page/page-types";

function refreshInaccessibleFrames(
  state: EmbeddedFrameStallState,
  observation: ApplyFormObservation | null,
): string[] {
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
}

export function noteStallObservation(
  ledger: InteractionLoopLedger,
  screen: string,
  observation: ApplyFormObservation,
): void {
  recordNavigationVisit(ledger, observation.url);
  const existing = ledger.byScreen.get(screen);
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
      existing.streak.visitEpoch !== ledger.navigation.visitEpoch ||
      (existing.streak.lastFormFingerprint !== null &&
        nextFp !== null &&
        existing.streak.lastFormFingerprint !== nextFp)
    ) {
      resetStreak(ledger, existing, observation);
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
  const state = ensure(ledger, screen, observation);
  if (state.streak.lastFormFingerprint === null) {
    state.streak.lastFormFingerprint = formProgressFingerprint(observation);
    if (state.streak.recentSignatures.length === 0 && observation.signature) {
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
    state.restriction.disabledApplyControls = restriction.disabledApplyControls;
    state.restriction.observationsSeen += 1;
  } else {
    state.restriction.notices = [];
    state.restriction.disabledApplyControls = [];
  }
}

export function noteStallScreenshot(
  ledger: InteractionLoopLedger,
  screen: string,
  observation: ApplyFormObservation | null,
  frameArg: string | undefined,
  image: BrowserPageImage,
): void {
  const state = ensure(ledger, screen, observation);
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
}

export function noteStallPointer(
  ledger: InteractionLoopLedger,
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
  const state = ensure(ledger, beforeScreen, sameScreenAfter ?? before);
  const framesBefore = refreshInaccessibleFrames(state.frame, before);
  const hitFrame = state.frame.screenshotFramesVerified
    ? frameAt(
        state.frame.knownScreenshotFrames,
        state.frame.viewport,
        { x: input.x, y: input.y },
        isVisibleScreenshotFrame,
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

  const framesAfter = refreshInaccessibleFrames(state.frame, sameScreenAfter);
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
}

export function noteStallKeyboard(
  ledger: InteractionLoopLedger,
  beforeScreen: string,
  afterScreen: string,
  tool: "type_keys" | "press_key",
  before: ApplyFormObservation | null,
  after: ApplyFormObservation | null,
  ok: boolean,
): void {
  const urlChanged = beforeScreen !== afterScreen || after === null;
  const existing = ledger.byScreen.get(beforeScreen);
  const hasEmbedded = Boolean(
    before?.embeddedFrames?.some((frame) =>
      isNonChallengeInaccessibleEmbeddedFrame(frame, before),
    ) || existing?.frame.inaccessibleFrames.length,
  );
  if (!hasEmbedded) {
    if (!urlChanged) {
      const state = ensure(ledger, beforeScreen, after ?? before);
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
  const state = ensure(
    ledger,
    beforeScreen,
    urlChanged ? null : (after ?? before),
  );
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
}

export function noteStallWait(
  ledger: InteractionLoopLedger,
  beforeScreen: string,
  afterScreen: string,
  kind: "wait" | "observe",
  before: ApplyFormObservation | null,
  after: ApplyFormObservation | null,
): void {
  const urlChanged = beforeScreen !== afterScreen || after === null;
  const existing = ledger.byScreen.get(beforeScreen);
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
  const state = ensure(ledger, beforeScreen, after ?? before);
  state.streak.lastFormFingerprint ??= formProgressFingerprint(after ?? before);
  if (kind === "wait") state.streak.waits += 1;
  else state.streak.observes += 1;
  state.streak.streakActions += 1;
  pushEvent(state.streak.recentEvents, `${kind} -> no URL/step/form change`);
}
