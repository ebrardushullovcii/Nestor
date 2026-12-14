import type {
  BrowserPageImage,
  RawApplyEmbeddedFrame,
  SubmissionActionRequest,
} from "@nestor/contracts";
import { describe, expect, it } from "vitest";
import { createInteractionLoopLedger } from "./stall-attempts";
import type { ApplyFormObservation } from "./types";

function makeObservation(
  overrides: Partial<ApplyFormObservation> = {},
): ApplyFormObservation {
  return {
    observedAt: "2026-12-08T12:00:00.000Z",
    signature: "sig-1",
    url: "https://careers.example.test/apply/role-1",
    origin: "https://careers.example.test",
    title: "Apply — Example",
    step: { index: null, total: null, label: null },
    bodyTextExcerpt: "Application form",
    headings: [],
    controls: [],
    actions: [
      {
        ref: "a0",
        label: "Submit application",
        kind: "final",
        visible: true,
        disabled: false,
      },
    ],
    links: [],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    loading: false,
    blocker: null,
    ...overrides,
  };
}

function makeImage(frames: BrowserPageImage["frames"]): BrowserPageImage {
  return {
    label: "Current page",
    dataUrl: "data:image/png;base64,AA==",
    bounds: { x: 0, y: 0, width: 1280, height: 800 },
    viewport: { width: 1280, height: 800 },
    frames,
  };
}

describe("createInteractionLoopLedger", () => {
  it("surfaces factual cross-origin embedded iframe interaction history when pointer/keyboard/screenshot attempts yield no DOM or URL progression", () => {
    const ledger = createInteractionLoopLedger();
    const screen = "primary|https://careers.example.test/apply/role-1";
    const embeddedFrame: RawApplyEmbeddedFrame = {
      origin: "https://jobs.embed.example.test",
      width: 960,
      height: 720,
      crossOrigin: true,
      readable: false,
      controlCount: 0,
      actionCount: 0,
    };
    const obs = makeObservation({
      actions: [],
      embeddedFrames: [embeddedFrame],
    });

    ledger.recordObservation(screen, obs);
    // Before any interaction attempts, nothing is emitted.
    expect(ledger.fact(screen)).toBe("");

    ledger.recordScreenshot(
      screen,
      obs,
      undefined,
      makeImage([
        {
          id: "f1",
          name: "embedded-ats",
          origin: "https://jobs.embed.example.test",
          bounds: { x: 120, y: 40, width: 960, height: 720 },
        },
      ]),
    );

    // First pointer click inside the unreadable cross-origin iframe.
    ledger.recordPointer(
      screen,
      screen,
      obs,
      { action: "click", x: 300, y: 200 },
      { ok: true, observedValue: "" },
      obs,
    );
    // Still only 1 attempt, no post-attempt screenshot yet -> wait for real attempt signal.
    expect(ledger.fact(screen)).toBe("");

    // Second interaction (keyboard input) + screenshot confirming 0 readable controls.
    ledger.recordKeyboard(screen, screen, "type_keys", obs, obs, true);
    ledger.recordScreenshot(
      screen,
      obs,
      undefined,
      makeImage([
        {
          id: "f1",
          name: "embedded-ats",
          origin: "https://jobs.embed.example.test",
          bounds: { x: 120, y: 40, width: 960, height: 720 },
        },
      ]),
    );
    ledger.recordWaitOrObserve(screen, screen, "observe", obs, obs);

    const fact = ledger.fact(screen);
    expect(fact).toContain(
      "Cross-origin embedded frame interaction history on this screen (data):",
    );
    expect(fact).toContain("https://jobs.embed.example.test");
    expect(fact).toContain('"pointerActions":1');
    expect(fact).toContain('"keyboardActions":1');
    expect(fact).toContain('"noProgressActions":2');
    expect(fact).toContain('"screenshotsAfterAttempt":1');
    expect(fact).toContain('"waitsOrObservesAfterAttempt":1');

    // Navigating to a new page clears the inaccessibility flag on the old screen.
    const nextScreen = "primary|https://jobs.embed.example.test/direct";
    ledger.recordPointer(
      screen,
      nextScreen,
      obs,
      { action: "click", x: 300, y: 200 },
      {
        ok: true,
        observedValue: "",
        clickFacts: {
          pageBefore: {
            origin: "https://careers.example.test",
            safePath: "/apply/role-1",
          },
          pageAfter: {
            origin: "https://jobs.embed.example.test",
            safePath: "/direct",
          },
          urlChanged: true,
          requestsAfterClick: [],
        },
      },
      makeObservation({ url: "https://jobs.embed.example.test/direct" }),
    );
    expect(ledger.fact(screen)).toBe("");
  });

  it("ignores CAPTCHA / challenge frames so challenge-attempts.ts remains their sole ledger", () => {
    const ledger = createInteractionLoopLedger();
    const screen = "primary|https://careers.example.test/apply/role-2";
    const obs = makeObservation({
      embeddedFrames: [
        {
          origin: "https://challenges.cloudflare.com",
          width: 320,
          height: 120,
          crossOrigin: true,
          readable: false,
          controlCount: 0,
          actionCount: 0,
        },
      ],
    });
    ledger.recordObservation(screen, obs);
    ledger.recordPointer(
      screen,
      screen,
      obs,
      { action: "click", x: 100, y: 100 },
      { ok: true, observedValue: "" },
      obs,
    );
    ledger.recordKeyboard(screen, screen, "press_key", obs, obs, true);
    expect(ledger.fact(screen)).toBe("");
  });

  it("surfaces factual submit attempt history after a no-progression press and stale/missing control errors, then clears on progression", () => {
    const ledger = createInteractionLoopLedger();
    const screen = "primary|https://job-boards.example.test/acme/jobs/123";
    const obs = makeObservation({
      url: "https://job-boards.example.test/acme/jobs/123",
      origin: "https://job-boards.example.test",
    });

    const trackingPing: SubmissionActionRequest = {
      method: "POST",
      host: "analytics.thirdparty.example",
      path: "/collect",
      status: 204,
      failure: null,
      finalSubmit: false,
    };

    // First submit press: no URL/step/DOM progression and 0 employer POSTs (only a tracking ping).
    ledger.recordSubmitAttempt({
      beforeScreen: screen,
      afterScreen: screen,
      before: obs,
      after: obs,
      ref: "a0",
      label: "Submit application",
      formOrigin: "https://job-boards.example.test",
      outcome: "outcome_uncertain",
      content: "Send ledger: outcome_uncertain",
      requestsAfterClick: [trackingPing],
      sendControlPresent: true,
      browserPressIssued: true,
    });
    // Single attempt does not trigger loop history yet.
    expect(ledger.fact(screen)).toBe("");

    // Second submit attempt fails with stale/missing control while the button remains visible.
    ledger.recordSubmitAttempt({
      beforeScreen: screen,
      afterScreen: screen,
      before: obs,
      after: obs,
      ref: "a0",
      label: "Submit application",
      formOrigin: "https://job-boards.example.test",
      outcome: "not_submitted",
      content: "Stale or missing control a0; observe again.",
      requestsAfterClick: [],
      sendControlPresent: true,
      browserPressIssued: true,
    });

    // Third attempt via refused submit_application.
    ledger.recordSubmitRefusal({
      screen,
      before: obs,
      after: obs,
      tool: "submit_application",
      ref: "a0",
      label: "Submit application",
      reason: "Stale or missing control; observe again.",
    });

    const fact = ledger.fact(screen);
    expect(fact).toContain(
      "Submit / send-control attempt history on this screen (data):",
    );
    expect(fact).toContain('"controlLabel":"Submit application"');
    expect(fact).toContain('"totalAttempts":3');
    expect(fact).toContain('"noProgressPresses":1');
    expect(fact).toContain('"staleOrMissingErrors":2');
    expect(fact).toContain('"employerPostRequestsObserved":0');
    expect(fact).toContain('"otherRequestsObserved":1');
    expect(fact).toContain('"sendControlStillVisible":true');

    // Genuine progression (navigation or confirmation) resets submit stall state.
    ledger.recordSubmitAttempt({
      beforeScreen: screen,
      afterScreen:
        "primary|https://job-boards.example.test/acme/jobs/123/thanks",
      before: obs,
      after: makeObservation({
        url: "https://job-boards.example.test/acme/jobs/123/thanks",
        origin: "https://job-boards.example.test",
      }),
      ref: "a0",
      label: "Submit application",
      outcome: "submitted",
      content: "Confirmed",
      browserPressIssued: true,
    });
    expect(ledger.fact(screen)).toBe("");
  });

  it("ignores unnamed Google reCAPTCHA frames with challenge context, clicks outside verified iframe bounds, stale screenshot frames after viewport invalidation, and non-stall submit outcomes", () => {
    const ledger = createInteractionLoopLedger();
    const screen = "primary|https://careers.example.test/apply/role-3";
    const challengeObs = makeObservation({
      bodyTextExcerpt: "Please complete the human verification to continue.",
      controls: [],
      embeddedFrames: [
        {
          origin: "https://www.google.com",
          width: 304,
          height: 78,
          crossOrigin: true,
          readable: false,
          controlCount: 0,
          actionCount: 0,
        },
      ],
    });
    ledger.recordObservation(screen, challengeObs);
    ledger.recordScreenshot(
      screen,
      challengeObs,
      undefined,
      makeImage([
        {
          id: "f1",
          name: "",
          origin: "https://www.google.com",
          bounds: { x: 100, y: 100, width: 304, height: 78 },
        },
      ]),
    );
    // Clicks outside an unnamed reCAPTCHA frame (or on it) never trigger generic iframe stall.
    ledger.recordPointer(
      screen,
      screen,
      challengeObs,
      { action: "click", x: 10, y: 10 },
      { ok: true, observedValue: "" },
      challengeObs,
    );
    ledger.recordPointer(
      screen,
      screen,
      challengeObs,
      { action: "click", x: 150, y: 120 },
      { ok: true, observedValue: "" },
      challengeObs,
    );
    expect(ledger.fact(screen)).toBe("");

    // Clicks OUTSIDE a non-challenge verified iframe + invalidateViewport drop stale screenshot facts.
    const embedScreen = "primary|https://careers.example.test/apply/role-4";
    const embedObs = makeObservation({ controls: [], actions: [] });
    ledger.recordScreenshot(
      embedScreen,
      embedObs,
      undefined,
      makeImage([
        {
          id: "f2",
          name: "embedded-ats",
          origin: "https://jobs.embed.example.test",
          bounds: { x: 200, y: 200, width: 600, height: 400 },
        },
      ]),
    );
    // Clicks at (20, 20) miss the iframe bounds and must NOT be counted as iframe attempts.
    ledger.recordPointer(
      embedScreen,
      embedScreen,
      embedObs,
      { action: "click", x: 20, y: 20 },
      { ok: true, observedValue: "" },
      embedObs,
    );
    ledger.recordPointer(
      embedScreen,
      embedScreen,
      embedObs,
      { action: "click", x: 30, y: 30 },
      { ok: true, observedValue: "" },
      embedObs,
    );
    expect(ledger.fact(embedScreen)).toBe("");
    // Click inside twice, then scroll (invalidateViewport) -> screenshot-only frame is cleared.
    ledger.recordPointer(
      embedScreen,
      embedScreen,
      embedObs,
      { action: "click", x: 300, y: 300 },
      { ok: true, observedValue: "" },
      embedObs,
    );
    ledger.recordPointer(
      embedScreen,
      embedScreen,
      embedObs,
      { action: "click", x: 300, y: 300 },
      { ok: true, observedValue: "" },
      embedObs,
    );
    expect(ledger.fact(embedScreen)).toContain("jobs.embed.example.test");
    ledger.invalidateViewport(embedScreen);
    expect(ledger.fact(embedScreen)).toBe("");

    // Submit attempts that change DOM signature, emit an employer POST, or fail before pressing never count as stalls.
    const submitScreen = "primary|https://careers.example.test/apply/role-5";
    const beforeObs = makeObservation({ signature: "sig-before" });
    const afterDomChanged = makeObservation({ signature: "sig-after" });
    ledger.recordSubmitAttempt({
      beforeScreen: submitScreen,
      afterScreen: submitScreen,
      before: beforeObs,
      after: beforeObs,
      ref: "a0",
      label: "Submit application",
      outcome: null,
      content: "Application send preparation failed.",
      browserPressIssued: false,
    });
    ledger.recordSubmitAttempt({
      beforeScreen: submitScreen,
      afterScreen: submitScreen,
      before: beforeObs,
      after: afterDomChanged,
      ref: "a0",
      label: "Submit application",
      outcome: "outcome_uncertain",
      content: "DOM changed",
      requestsAfterClick: [],
      sendControlPresent: true,
      browserPressIssued: true,
    });
    ledger.recordSubmitAttempt({
      beforeScreen: submitScreen,
      afterScreen: submitScreen,
      before: beforeObs,
      after: beforeObs,
      ref: "a0",
      label: "Submit application",
      outcome: "outcome_uncertain",
      content: "POST observed",
      requestsAfterClick: [
        {
          method: "POST",
          host: "careers.example.test",
          path: "/apply/role-5",
          status: 200,
          failure: null,
          finalSubmit: true,
        },
      ],
      sendControlPresent: true,
      browserPressIssued: true,
    });
    expect(ledger.fact(submitScreen)).toBe("");
  });

  it("tracks repeated unresponsive CTA clicks, failed pointer/checkbox actions, application restriction notices, and URL bounce / onboarding detour loops", () => {
    const ledger = createInteractionLoopLedger();
    const jobUrl = "https://board.example.test/jobs/70713";
    const profileUrl = "https://board.example.test/application/personal";
    const screenA = `primary|${jobUrl}`;
    const obsA = makeObservation({
      url: jobUrl,
      origin: "https://board.example.test",
      signature: "sig-cta",
      actions: [
        {
          ref: "a0",
          label: "Apply",
          kind: "advance",
          visible: true,
          disabled: false,
        },
      ],
    });
    ledger.recordObservation(screenA, obsA);
    // Repeated unresponsive CTA clicks with zero DOM/URL progression.
    ledger.recordClick({
      beforeScreen: screenA,
      afterScreen: screenA,
      before: obsA,
      after: obsA,
      ref: "a0",
      label: "Apply",
    });
    expect(ledger.fact(screenA)).toBe("");
    ledger.recordClick({
      beforeScreen: screenA,
      afterScreen: screenA,
      before: obsA,
      after: obsA,
      ref: "a0",
      label: "Apply",
    });
    // Failed pointer + failed set_checkbox outside cross-origin iframes.
    ledger.recordPointer(
      screenA,
      screenA,
      obsA,
      { action: "click", x: 400, y: 200 },
      { ok: false, error: "The browser pointer action failed." },
      obsA,
    );
    ledger.recordControlAttempt({
      beforeScreen: screenA,
      afterScreen: screenA,
      tool: "set_checkbox",
      before: obsA,
      after: obsA,
      ref: "c31",
      label: "Confirm profile",
      refused: true,
      reason: "The box would not change.",
    });
    const controlFact = ledger.fact(screenA);
    expect(controlFact).toContain(
      "Control history on this screen (unchanged can mean the value was already set):",
    );
    expect(controlFact).toContain('"unresponsiveClicks":2');
    expect(controlFact).toContain('"failedPointerActions":1');
    expect(controlFact).toContain('"failedControlActions":1');

    // Explicit location-block notice with disabled Send/Apply button.
    const modalScreen = "primary|https://talent.example.test/jobs/554";
    const restrictedObs = makeObservation({
      url: "https://talent.example.test/jobs/554",
      origin: "https://talent.example.test",
      bodyTextExcerpt:
        "ExampleCo is not accepting applications from your current location due to timezone or relocation constraints.",
      actions: [
        {
          ref: "a1",
          label: "Send application",
          kind: "final",
          visible: true,
          disabled: true,
        },
      ],
    });
    ledger.recordObservation(modalScreen, restrictedObs);
    const restrictionFact = ledger.fact(modalScreen);
    expect(restrictionFact).toContain(
      "Observed application restriction on this screen (data):",
    );
    expect(restrictionFact).toContain(
      "not accepting applications from your current location",
    );
    expect(restrictionFact).toContain(
      '"disabledApplyControls":["Send application"]',
    );

    // Run-wide URL bounce cycle (A <-> B) and onboarding/profile detours.
    const bounceLedger = createInteractionLoopLedger();
    const obsProfile = makeObservation({
      url: profileUrl,
      origin: "https://board.example.test",
    });
    bounceLedger.recordObservation(screenA, obsA);
    bounceLedger.recordObservation(`primary|${profileUrl}`, obsProfile);
    bounceLedger.recordObservation(screenA, obsA);
    bounceLedger.recordObservation(`primary|${profileUrl}`, obsProfile);
    bounceLedger.recordObservation(screenA, obsA);
    const navFact = bounceLedger.fact(screenA);
    expect(navFact).toContain(
      "Navigation revisit / detour history in this run (data):",
    );
    expect(navFact).toContain('"currentUrlVisits":3');
    expect(navFact).toContain("bounceCycles");

    // Multi-step onboarding / builder detour pages.
    const detourLedger = createInteractionLoopLedger();
    for (const path of [
      "/onboarding/step-1",
      "/builder/projects",
      "/profile/settings",
    ]) {
      const url = `https://platform.example.test${path}`;
      detourLedger.recordObservation(
        `primary|${url}`,
        makeObservation({ url, origin: "https://platform.example.test" }),
      );
    }
    const detourFact = detourLedger.fact(
      "primary|https://platform.example.test/profile/settings",
    );
    expect(detourFact).toContain('"onboardingOrProfileDetourPages":3');
  });

  it("persists failed send history across post-submit bounce redirects and detects 3-page revisit cycles, resetting on confirmed send", () => {
    const ledger = createInteractionLoopLedger();
    const formUrl = "https://portal.employer.test/submit-profile/role-654";
    const submissionsUrl = "https://portal.employer.test/submissions";
    const detailsUrl = "https://portal.employer.test/job-details/role-654";
    const formScreen = `primary|${formUrl}`;
    const formObs = makeObservation({
      url: formUrl,
      origin: "https://portal.employer.test",
    });
    const submissionsObs = makeObservation({
      url: submissionsUrl,
      origin: "https://portal.employer.test",
      bodyTextExcerpt: "No submissions found",
    });
    const detailsObs = makeObservation({
      url: detailsUrl,
      origin: "https://portal.employer.test",
    });

    ledger.recordObservation(formScreen, formObs);
    // Submit bounces to /submissions -> /job-details -> model records send failed.
    ledger.recordSubmitAttempt({
      beforeScreen: formScreen,
      afterScreen: `primary|${submissionsUrl}`,
      before: formObs,
      after: submissionsObs,
      ref: "a0",
      label: "Apply",
      outcome: "outcome_uncertain",
      content: "Redirected to submissions",
      browserPressIssued: true,
    });
    ledger.recordObservation(`primary|${submissionsUrl}`, submissionsObs);
    ledger.recordObservation(`primary|${detailsUrl}`, detailsObs);
    ledger.recordFailedSendOutcome({
      sendCallId: "send-bounce-1",
      formUrl,
      currentUrl: detailsUrl,
      evidence: "Portal shows No submissions found and still offers Apply.",
    });
    // Returning to /submit-profile completes the 3-page cycle and revisits failed form URL.
    ledger.recordObservation(formScreen, formObs);

    const fact = ledger.fact(formScreen);
    expect(fact).toContain("Failed submit history in this run (data):");
    expect(fact).toContain('"failedSendAttempts":1');
    expect(fact).toContain('"revisitingFailedFormUrl":true');
    expect(fact).toContain(
      "Navigation revisit / detour history in this run (data):",
    );
    expect(fact).toContain("revisitCycles");

    // Confirmed send clears run-wide failed send and cycle history.
    ledger.clear();
    expect(ledger.fact(formScreen)).toBe("");
  });

  it("detects DOM-jitter / dropdown-toggle oscillations and same-screen wait/observe streaks, resetting cleanly on real form progress", () => {
    const ledger = createInteractionLoopLedger();
    const screen = "primary|https://portal.employer.test/submit-profile/role-9";
    const baseControl: ApplyFormObservation["controls"][number] = {
      ref: "c0",
      kind: "combobox",
      label: "Work Authorization",
      groupLabel: "",
      placeholder: "Select",
      value: "",
      selectedOptionLabel: "",
      checked: false,
      answered: false,
      answerUnverified: false,
      required: true,
      disabled: false,
      readOnly: false,
      visible: true,
      invalid: false,
      validationMessage: "",
      options: ["Yes", "No"],
      questionKind: "other",
      answerControlType: "single_choice",
    };
    const closedObs = makeObservation({
      url: "https://portal.employer.test/submit-profile/role-9",
      origin: "https://portal.employer.test",
      signature: "sig-closed",
      controls: [baseControl],
    });
    const openObs = makeObservation({
      url: "https://portal.employer.test/submit-profile/role-9",
      origin: "https://portal.employer.test",
      signature: "sig-open",
      bodyTextExcerpt: "Application form\nYes\nNo",
      controls: [baseControl],
    });

    ledger.recordObservation(screen, closedObs);
    // Open -> close -> open -> close without committing a value oscillates signatures.
    ledger.recordClick({
      beforeScreen: screen,
      afterScreen: screen,
      before: closedObs,
      after: openObs,
      ref: "c0",
      label: "Work Authorization",
    });
    ledger.recordClick({
      beforeScreen: screen,
      afterScreen: screen,
      before: openObs,
      after: closedObs,
      ref: "c0",
      label: "Work Authorization",
    });
    ledger.recordClick({
      beforeScreen: screen,
      afterScreen: screen,
      before: closedObs,
      after: openObs,
      ref: "c0",
      label: "Work Authorization",
    });
    ledger.recordWaitOrObserve(screen, screen, "wait", openObs, openObs);

    const oscillatedFact = ledger.fact(screen);
    expect(oscillatedFact).toContain(
      "Control history on this screen (unchanged can mean the value was already set):",
    );
    expect(oscillatedFact).toContain(
      "Same-screen no-progress streak on this screen (data):",
    );
    expect(oscillatedFact).toContain('"signatureOscillations":2');

    // Genuine form progress (committing an answer) resets the streak.
    const answeredObs = makeObservation({
      url: "https://portal.employer.test/submit-profile/role-9",
      origin: "https://portal.employer.test",
      signature: "sig-answered",
      controls: [
        {
          ...baseControl,
          value: "Yes",
          selectedOptionLabel: "Yes",
          answered: true,
        },
      ],
    });
    ledger.recordObservation(screen, answeredObs);
    expect(ledger.fact(screen)).not.toContain(
      "Same-screen no-progress streak on this screen (data):",
    );

    // Repeated waits/observes on a plain screen (no cross-origin iframe) surface a streak.
    const waitLedger = createInteractionLoopLedger();
    waitLedger.recordObservation(screen, closedObs);
    waitLedger.recordWaitOrObserve(screen, screen, "wait", closedObs, closedObs);
    waitLedger.recordWaitOrObserve(
      screen,
      screen,
      "observe",
      closedObs,
      closedObs,
    );
    waitLedger.recordWaitOrObserve(screen, screen, "wait", closedObs, closedObs);
    const waitFact = waitLedger.fact(screen);
    expect(waitFact).toContain(
      "Same-screen no-progress streak on this screen (data):",
    );
    expect(waitFact).toContain('"waits":2');
    expect(waitFact).toContain('"observes":1');

    // Revealing a hidden control counts as real form progress and resets the streak.
    const hiddenThenVisible = makeObservation({
      url: "https://portal.employer.test/submit-profile/role-9",
      origin: "https://portal.employer.test",
      signature: "sig-revealed",
      controls: [
        baseControl,
        {
          ...baseControl,
          ref: "c1",
          label: "Visa details",
          visible: true,
        },
      ],
    });
    const hiddenBefore = makeObservation({
      url: "https://portal.employer.test/submit-profile/role-9",
      origin: "https://portal.employer.test",
      signature: "sig-hidden",
      controls: [
        baseControl,
        {
          ...baseControl,
          ref: "c1",
          label: "Visa details",
          visible: false,
        },
      ],
    });
    const revealLedger = createInteractionLoopLedger();
    revealLedger.recordObservation(screen, hiddenBefore);
    revealLedger.recordWaitOrObserve(
      screen,
      screen,
      "wait",
      hiddenBefore,
      hiddenBefore,
    );
    revealLedger.recordWaitOrObserve(
      screen,
      screen,
      "wait",
      hiddenBefore,
      hiddenBefore,
    );
    revealLedger.recordWaitOrObserve(
      screen,
      screen,
      "wait",
      hiddenBefore,
      hiddenBefore,
    );
    expect(revealLedger.fact(screen)).toContain(
      "Same-screen no-progress streak on this screen (data):",
    );
    revealLedger.recordObservation(screen, hiddenThenVisible);
    expect(revealLedger.fact(screen)).toBe("");

    // Leaving a screen and returning later resets consecutive streak counts.
    const leaveLedger = createInteractionLoopLedger();
    leaveLedger.recordObservation(screen, closedObs);
    leaveLedger.recordWaitOrObserve(screen, screen, "wait", closedObs, closedObs);
    leaveLedger.recordWaitOrObserve(screen, screen, "wait", closedObs, closedObs);
    const otherUrl = "https://portal.employer.test/other-step";
    leaveLedger.recordObservation(
      `primary|${otherUrl}`,
      makeObservation({
        url: otherUrl,
        origin: "https://portal.employer.test",
      }),
    );
    leaveLedger.recordObservation(screen, closedObs);
    leaveLedger.recordWaitOrObserve(screen, screen, "wait", closedObs, closedObs);
    expect(leaveLedger.fact(screen)).toBe("");
  });
});
