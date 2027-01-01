import { eventTexts } from "./attempt-history";
import type { InteractionLoopLedger } from "./stall-state";
import { type ScreenInteractionState, hasFrameAttempt } from "./stall-state";
import { normalizeTrackableUrl } from "./stall-page";

/** What was tried on an embedded frame nobody can read from here. */
function unreadableFrameFact(state: ScreenInteractionState): string | null {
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
            waitsOrObservesAfterAttempt: frame.waitsOrObservesAfterAttempt,
          }
        : {}),
      recentEvents: eventTexts(frame.recentEvents),
    };
    return `Cross-origin embedded frame interaction history on this screen (data): ${JSON.stringify(data)}`;
  }

  return null;
}

/** Send presses on this screen that went nowhere. */
function submitAttemptsFact(state: ScreenInteractionState): string | null {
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
      recentEvents: eventTexts(submit.recentEvents),
    };
    return `Submit / send-control attempt history on this screen (data): ${JSON.stringify(data)}`;
  }

  return null;
}

/** Clicks and keys on this screen that changed nothing. */
function controlAttemptsFact(state: ScreenInteractionState): string | null {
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
      recentEvents: eventTexts(controls.recentEvents),
    };
    return `Control history on this screen (unchanged can mean the value was already set): ${JSON.stringify(data)}`;
  }

  return null;
}

/** A notice on the page that applying is not possible. */
function restrictionFact(state: ScreenInteractionState): string | null {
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
    return `Observed application restriction on this screen (data): ${JSON.stringify(data)}`;
  }

  return null;
}

/** How long the run has stayed on this screen without progress. */
function sameScreenFact(state: ScreenInteractionState): string | null {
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
      ...(streak.screenshots > 0 ? { screenshots: streak.screenshots } : {}),
      ...(streak.otherNoProgressActions > 0
        ? { otherNoProgressActions: streak.otherNoProgressActions }
        : {}),
      ...(streak.signatureOscillations > 0
        ? { signatureOscillations: streak.signatureOscillations }
        : {}),
      recentEvents: eventTexts(streak.recentEvents),
    };
    return `Same-screen no-progress streak on this screen (data): ${JSON.stringify(data)}`;
  }

  return null;
}

/** Failed sends and going round in circles, over the whole run. */
function wholeRunFacts(
  ledger: InteractionLoopLedger,
  screenUrl: string | null | undefined,
): string[] {
  const lines: string[] = [];
  const currentUrl =
    normalizeTrackableUrl(screenUrl ?? ledger.navigation.lastUrl) ?? null;
  const currentVisits = currentUrl
    ? (ledger.navigation.visitCounts.get(currentUrl) ?? 0)
    : 0;
  const repeatedBounces = [...ledger.navigation.bouncePairs.entries()]
    .filter(([, count]) => count >= 2)
    .map(([pair, count]) => `${pair} (x${count})`);
  const allMultiHopCycles = [...ledger.navigation.revisitCycles.entries()].map(
    ([cycle, count]) => (count > 1 ? `${cycle} (x${count})` : cycle),
  );
  const repeatedMultiHopCycles = [...ledger.navigation.revisitCycles.entries()]
    .filter(([, count]) => count >= 2)
    .map(([cycle, count]) => `${cycle} (x${count})`);
  const detourCount = ledger.navigation.detourUrls.size;
  const failedFormUrls = [
    ...new Set(
      ledger.failedSends.entries
        .map((entry) => entry.formUrl)
        .filter((url): url is string => Boolean(url)),
    ),
  ];
  const revisitingFailedFormUrl = Boolean(
    currentUrl && failedFormUrls.includes(currentUrl),
  );
  const hasCycle = repeatedBounces.length > 0 || allMultiHopCycles.length > 0;
  if (
    ledger.failedSends.entries.length >= 2 ||
    (ledger.failedSends.entries.length >= 1 &&
      (revisitingFailedFormUrl || hasCycle))
  ) {
    const data = {
      failedSendAttempts: ledger.failedSends.entries.length,
      ...(revisitingFailedFormUrl ? { revisitingFailedFormUrl: true } : {}),
      ...(failedFormUrls.length > 0 ? { failedFormUrls } : {}),
      recentFailures: ledger.failedSends.entries.slice(-4).map((entry) => ({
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
    (ledger.failedSends.entries.length > 0 && allMultiHopCycles.length > 0)
  ) {
    const data = {
      ...(currentUrl ? { currentUrl, currentUrlVisits: currentVisits } : {}),
      ...(repeatedBounces.length > 0 ? { bounceCycles: repeatedBounces } : {}),
      ...(allMultiHopCycles.length > 0
        ? { revisitCycles: allMultiHopCycles }
        : {}),
      ...(detourCount >= 3
        ? {
            onboardingOrProfileDetourPages: detourCount,
            detourUrls: [...ledger.navigation.detourUrls].slice(-5),
          }
        : {}),
      recentPath: ledger.navigation.recentUrls.slice(-6),
    };
    lines.push(
      `Navigation revisit / detour history in this run (data): ${JSON.stringify(data)}`,
    );
  }

  return lines;
}

/** Everything worth telling the model about getting nowhere, one line per kind. */
export function stallFact(
  ledger: InteractionLoopLedger,
  screen: string,
): string {
  const state = ledger.byScreen.get(screen);
  const onThisScreen = state
    ? [
        unreadableFrameFact(state),
        submitAttemptsFact(state),
        controlAttemptsFact(state),
        restrictionFact(state),
        sameScreenFact(state),
      ]
    : [];
  return [
    ...onThisScreen.filter((line) => line !== null),
    ...wholeRunFacts(ledger, state?.controls.url),
  ].join("\n");
}
