import { describe, expect, it } from "vitest";
import type {
  ApplyWriteResult,
  BrowserPageImage,
  SubmissionActionRequest,
} from "@nestor/contracts";
import {
  classifyChallengeRequest,
  createChallengeAttemptLedger,
} from "./challenge-attempts";
import type { ApplyFormObservation } from "./types";

function makeObservation(
  overrides: Partial<ApplyFormObservation> = {},
): ApplyFormObservation {
  return {
    observedAt: "2026-12-08T08:00:00.000Z",
    signature: "sig-1",
    url: "https://careers.example.test/apply/role-123?source=board",
    origin: "https://careers.example.test",
    title: "Apply - Example Corp",
    step: { label: null, index: null, total: null },
    bodyTextExcerpt: "Apply for Backend Engineer\nHuman Check",
    headings: [{ level: 1, text: "Apply for Backend Engineer" }],
    controls: [
      {
        ref: "c0",
        kind: "long_text",
        label: "Site verification response",
        groupLabel: "",
        placeholder: "",
        required: false,
        disabled: false,
        readOnly: false,
        visible: false,
        value: "",
        checked: false,
        options: [],
        selectedOptionLabel: "",
        invalid: false,
        validationMessage: "",
        questionKind: "other",
        answerControlType: "text",
        answered: false,
      },
    ],
    actions: [],
    links: [],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    loading: false,
    blocker: null,
    ...overrides,
  };
}

function makeScreenshot(
  frames: BrowserPageImage["frames"],
  label = "Current page",
): BrowserPageImage {
  return {
    label,
    dataUrl: "data:image/png;base64,AA==",
    bounds: { x: 0, y: 0, width: 1280, height: 800 },
    viewport: { width: 1280, height: 800 },
    frames,
  };
}

function req(
  overrides: Partial<SubmissionActionRequest>,
): SubmissionActionRequest {
  return {
    method: "POST",
    host: "www.google.com",
    path: "/recaptcha/api2/reload",
    status: 200,
    failure: null,
    finalSubmit: false,
    ...overrides,
  };
}

describe("classifyChallengeRequest", () => {
  it("classifies major CAPTCHA / anti-bot endpoints and ignores ordinary requests", () => {
    expect(
      classifyChallengeRequest(req({ path: "/recaptcha/api2/userverify" })),
    ).toMatchObject({ provider: "reCAPTCHA", kind: "verify" });
    expect(
      classifyChallengeRequest(req({ path: "/recaptcha/enterprise/reload" })),
    ).toMatchObject({ provider: "reCAPTCHA", kind: "reload" });
    expect(
      classifyChallengeRequest(
        req({ method: "GET", path: "/recaptcha/api2/payload" }),
      ),
    ).toMatchObject({ provider: "reCAPTCHA", kind: "payload" });
    expect(
      classifyChallengeRequest(req({ path: "/recaptcha/api2/replaceimage" })),
    ).toMatchObject({ provider: "reCAPTCHA", kind: "check" });
    expect(
      classifyChallengeRequest(
        req({ host: "api.hcaptcha.com", path: "/checkcaptcha/abc" }),
      ),
    ).toMatchObject({ provider: "hCaptcha", kind: "verify" });
    expect(
      classifyChallengeRequest(
        req({ host: "api.hcaptcha.com", path: "/getcaptcha/abc" }),
      ),
    ).toMatchObject({ provider: "hCaptcha", kind: "reload" });
    expect(
      classifyChallengeRequest(
        req({
          host: "careers.example.test",
          path: "/cdn-cgi/challenge-platform/h/b/flow",
        }),
      ),
    ).toMatchObject({ provider: "Cloudflare", kind: "check" });
    expect(
      classifyChallengeRequest(
        req({
          method: "GET",
          host: "challenges.cloudflare.com",
          path: "/turnstile/v0/api.js",
        }),
      ),
    ).toBeNull();
    expect(
      classifyChallengeRequest(
        req({ host: "careers.example.test", path: "/api/applications" }),
      ),
    ).toBeNull();
  });
});

describe("createChallengeAttemptLedger", () => {
  it("tracks visual reCAPTCHA attempts, reloads, waits, and persisting frames per screen", () => {
    const ledger = createChallengeAttemptLedger();
    const screen = "https://careers.example.test/apply/role-123|";
    const obs = makeObservation();
    const checkboxFrame = {
      id: "frame1",
      name: "a-checkbox",
      origin: "https://www.google.com",
      bounds: { x: 100, y: 500, width: 304, height: 78 },
    };
    const gridFrame = {
      id: "frame2",
      name: "c-challenge",
      origin: "https://www.google.com",
      bounds: { x: 140, y: 120, width: 400, height: 580 },
    };

    // Initial screenshot before any attempt produces no lineage noise.
    ledger.recordScreenshot(
      screen,
      obs,
      undefined,
      makeScreenshot([checkboxFrame]),
    );
    expect(ledger.fact(screen)).toBe("");

    // Click checkbox -> opens image grid (first puzzle load, not yet a reload).
    const checkboxResult: ApplyWriteResult = {
      ok: true,
      observedValue: "click",
      clickFacts: {
        pageBefore: {
          origin: "https://careers.example.test",
          safePath: "/apply/role-123",
        },
        pageAfter: {
          origin: "https://careers.example.test",
          safePath: "/apply/role-123",
        },
        urlChanged: false,
        requestsAfterClick: [
          req({ path: "/recaptcha/api2/reload" }),
          req({ method: "GET", path: "/recaptcha/api2/payload" }),
        ],
      },
    };
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 130, y: 535 },
      checkboxResult,
      obs,
    );
    const afterOpen = JSON.parse(
      ledger.fact(screen).slice(ledger.fact(screen).indexOf("{")),
    ) as Record<string, unknown>;
    expect(afterOpen.puzzlesLoaded).toBe(1);
    expect(afterOpen.challengeReloads).toBeUndefined();

    // Screenshot shows image-grid challenge frame open.
    ledger.recordScreenshot(
      screen,
      obs,
      "frame2",
      makeScreenshot([checkboxFrame, gridFrame], "Current frame frame2"),
    );

    // Click three tiles inside gridFrame (collapsed to x3 in recentEvents).
    const tileResult: ApplyWriteResult = {
      ok: true,
      observedValue: "click",
      clickFacts: {
        pageBefore: {
          origin: "https://careers.example.test",
          safePath: "/apply/role-123",
        },
        pageAfter: {
          origin: "https://careers.example.test",
          safePath: "/apply/role-123",
        },
        urlChanged: false,
        requestsAfterClick: [],
      },
    };
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 200, y: 260 },
      tileResult,
      obs,
    );
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 300, y: 260 },
      tileResult,
      obs,
    );
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 400, y: 260 },
      tileResult,
      obs,
    );

    // Click Verify -> triggers userverify + reload + payload; page says Verification expired.
    const expiredObs = makeObservation({
      validationErrors: ["Verification expired. Check the checkbox again."],
    });
    const verifyResult: ApplyWriteResult = {
      ok: true,
      observedValue: "click",
      clickFacts: {
        pageBefore: {
          origin: "https://careers.example.test",
          safePath: "/apply/role-123",
        },
        pageAfter: {
          origin: "https://careers.example.test",
          safePath: "/apply/role-123",
        },
        urlChanged: false,
        requestsAfterClick: [
          req({ path: "/recaptcha/api2/userverify" }),
          req({ path: "/recaptcha/api2/reload" }),
          req({ method: "GET", path: "/recaptcha/api2/payload" }),
        ],
      },
    };
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 480, y: 650 },
      verifyResult,
      expiredObs,
    );

    // Wait 20s and take another screenshot where gridFrame still persists.
    ledger.recordWait(screen, screen, 20_000, expiredObs);
    ledger.recordScreenshot(
      screen,
      expiredObs,
      "frame2",
      makeScreenshot([checkboxFrame, gridFrame], "Current frame frame2"),
    );

    const factLine = ledger.fact(screen);
    expect(factLine).toContain(
      "Challenge / CAPTCHA attempt history on this screen (data):",
    );
    const json = JSON.parse(factLine.slice(factLine.indexOf("{"))) as Record<
      string,
      unknown
    >;
    expect(json).toMatchObject({
      url: "https://careers.example.test/apply/role-123?source=board",
      pointerActions: 5,
      verifySubmissions: 1,
      puzzlesLoaded: 2,
      challengeReloads: 1,
      waits: 1,
      totalWaitMs: 20_000,
      screenshotsAfterAttempt: 2,
      challengeStillPresent: true,
      visibleChallengeFrames: [
        "frame1 (https://www.google.com, 304x78)",
        "frame2 (https://www.google.com, 400x580)",
      ],
      pageSignals: [
        "Verification expired. Check the checkbox again.",
        "Human Check",
      ],
    });
    expect(json.recentEvents).toEqual(
      expect.arrayContaining([
        "pointer click in frame2 (https://www.google.com) (x3)",
        expect.stringContaining("reCAPTCHA userverify (200)"),
        "wait 20s -> challenge still present",
      ]),
    );

    // A different screen has no challenge history; clear() wipes it cleanly.
    expect(ledger.fact("https://careers.example.test/confirmation|")).toBe("");
    ledger.clear();
    expect(ledger.fact(screen)).toBe("");
  });

  it("ignores ordinary pointer clicks on forms without an active visible challenge", () => {
    const ledger = createChallengeAttemptLedger();
    const screen = "https://careers.example.test/apply/role-456|";
    const ordinaryObs = makeObservation({
      bodyTextExcerpt: "Apply for Staff Engineer\nFirst name\nLast name",
      // Hidden invisible-v3 response textarea present, but no visible challenge frame or error.
    });
    const mapFrame = {
      id: "frame1",
      name: "office-map",
      origin: "https://www.google.com",
      bounds: { x: 40, y: 40, width: 300, height: 200 },
    };
    ledger.recordScreenshot(
      screen,
      makeObservation({
        bodyTextExcerpt: "Apply for Staff Engineer",
        controls: [],
      }),
      undefined,
      makeScreenshot([mapFrame]),
    );
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 100, y: 100 },
      { ok: true, observedValue: "click" },
      makeObservation({
        bodyTextExcerpt: "Apply for Staff Engineer",
        controls: [],
      }),
    );
    expect(ledger.fact(screen)).toBe("");

    // Even with hidden Site verification response and passive reCAPTCHA footer,
    // clicking outside any challenge frame does not emit false history.
    const passiveFooterObs = makeObservation({
      bodyTextExcerpt:
        "Apply for Staff Engineer\nThis site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.",
    });
    ledger.recordScreenshot(
      screen,
      passiveFooterObs,
      undefined,
      makeScreenshot([]),
    );
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 300, y: 300 },
      { ok: true, observedValue: "click" },
      passiveFooterObs,
    );
    expect(ledger.fact(screen)).toBe("");
    ledger.recordScreenshot(screen, ordinaryObs, undefined, makeScreenshot([]));
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 300, y: 300 },
      { ok: true, observedValue: "click" },
      ordinaryObs,
    );
    expect(ledger.fact(screen)).toBe("");
  });

  it("ignores offscreen frames, post-scroll stale coordinates, dismissed widgets, and ordinary Try again buttons", () => {
    const ledger = createChallengeAttemptLedger();
    const screen = "https://careers.example.test/apply/role-789|";
    const plainObs = makeObservation({
      bodyTextExcerpt: "Apply for Product Engineer\nSubmit",
      controls: [],
    });

    // An ordinary "Try again" button (and refused click) with no challenge evidence is ignored.
    ledger.recordClick(
      screen,
      screen,
      plainObs,
      { ref: "a0", label: "Try again" },
      undefined,
      plainObs,
      { refused: true },
    );
    ledger.recordClick(
      screen,
      screen,
      plainObs,
      { ref: "a0", label: "Try again" },
      undefined,
      plainObs,
    );
    expect(ledger.fact(screen)).toBe("");

    // An offscreen challenge frame (below viewport) is not counted as visible or hit.
    const offscreenFrame = {
      id: "frame1",
      name: "c-challenge",
      origin: "https://www.google.com",
      bounds: { x: 100, y: 950, width: 400, height: 580 },
    };
    ledger.recordScreenshot(
      screen,
      plainObs,
      undefined,
      makeScreenshot([offscreenFrame]),
    );
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 200, y: 1000 },
      { ok: true, observedValue: "click" },
      plainObs,
    );
    expect(ledger.fact(screen)).toBe("");

    // Clicking outside a visible challenge frame does not falsely count as a CAPTCHA attempt,
    // and scrolling invalidates prior screenshot frame coordinates.
    const visibleFrame = {
      id: "frame1",
      name: "c-challenge",
      origin: "https://www.google.com",
      bounds: { x: 100, y: 100, width: 300, height: 300 },
    };
    ledger.recordScreenshot(
      screen,
      plainObs,
      undefined,
      makeScreenshot([visibleFrame]),
    );
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 900, y: 50 },
      { ok: true, observedValue: "click" },
      plainObs,
    );
    expect(ledger.fact(screen)).toBe("");

    // Clicking Verify without a reload clears framesVerified so a later wait on a
    // clean page does not falsely claim the dismissed challenge is still present.
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 250, y: 350 },
      {
        ok: true,
        observedValue: "click",
        clickFacts: {
          pageBefore: {
            origin: "https://careers.example.test",
            safePath: "/apply/role-789",
          },
          pageAfter: {
            origin: "https://careers.example.test",
            safePath: "/apply/role-789",
          },
          urlChanged: false,
          requestsAfterClick: [req({ path: "/recaptcha/api2/userverify" })],
        },
      },
      plainObs,
    );
    ledger.recordWait(screen, screen, 5_000, plainObs);
    const afterDismiss = JSON.parse(
      ledger.fact(screen).slice(ledger.fact(screen).indexOf("{")),
    ) as Record<string, unknown>;
    expect(afterDismiss.challengeStillPresent).toBe(false);
    expect(afterDismiss.visibleChallengeFrames).toBeUndefined();
    expect(afterDismiss.pointerActions).toBe(1);

    // After scroll, clicking at the old challenge coordinates with no challenge requests
    // does not increment pointerActions.
    ledger.invalidateViewport(screen);
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 250, y: 350 },
      { ok: true, observedValue: "click" },
      plainObs,
    );
    const afterScrollClick = JSON.parse(
      ledger.fact(screen).slice(ledger.fact(screen).indexOf("{")),
    ) as Record<string, unknown>;
    expect(afterScrollClick.pointerActions).toBe(1);
  });

  it("never copies another tab or destination page's URL or text onto the starting screen", () => {
    const ledger = createChallengeAttemptLedger();
    const employerScreen = "https://careers.example.test/apply/role-999|";
    const privateScreen = "tab:aux1|https://mail.example.test/inbox|";
    const employerObs = makeObservation({
      url: "https://careers.example.test/apply/role-999",
    });
    const privateObs = makeObservation({
      url: "https://mail.example.test/inbox?token=secret-value",
      bodyTextExcerpt: "Security check private inbox secret",
    });
    const frame = {
      id: "frame1",
      name: "c-challenge",
      origin: "https://www.google.com",
      bounds: { x: 100, y: 100, width: 300, height: 300 },
    };
    ledger.recordScreenshot(
      employerScreen,
      employerObs,
      undefined,
      makeScreenshot([frame]),
    );
    // Pointer navigates away to another screen (or untracked tab passed as null).
    ledger.recordPointer(
      employerScreen,
      privateScreen,
      { action: "click", x: 200, y: 200 },
      {
        ok: true,
        observedValue: "click",
        clickFacts: {
          pageBefore: {
            origin: "https://careers.example.test",
            safePath: "/apply/role-999",
          },
          pageAfter: {
            origin: "https://mail.example.test",
            safePath: "/inbox",
          },
          urlChanged: true,
          requestsAfterClick: [req({ path: "/recaptcha/api2/userverify" })],
        },
      },
      null,
    );
    // Wait transitioning to a different screen also keeps destination data isolated.
    ledger.recordWait(employerScreen, privateScreen, 5_000, privateObs);
    const fact = ledger.fact(employerScreen);
    expect(fact).not.toContain("mail.example.test");
    expect(fact).not.toContain("private inbox");
    const json = JSON.parse(fact.slice(fact.indexOf("{"))) as Record<
      string,
      unknown
    >;
    expect(json.url).toBe("https://careers.example.test/apply/role-999");
    expect(json.challengeStillPresent).toBe(false);
  });

  it("tracks repeated Cloudflare Turnstile resets, browser-verification refusal notices, and HTTP 412 submit rejections", () => {
    const ledger = createChallengeAttemptLedger();
    const screen = "https://apply.example.test/j/ROLE123|";
    const turnstileFrame = {
      id: "cf1",
      name: "cf-chl-widget-abc",
      origin: "https://challenges.cloudflare.com",
      bounds: { x: 80, y: 400, width: 300, height: 65 },
    };
    const obs = makeObservation({
      url: "https://apply.example.test/j/ROLE123",
      origin: "https://apply.example.test",
      bodyTextExcerpt: "Apply for Systems Engineer\nVerify you are human",
    });
    ledger.recordScreenshot(
      screen,
      obs,
      undefined,
      makeScreenshot([turnstileFrame]),
    );
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 120, y: 430 },
      {
        ok: true,
        observedValue: "click",
        clickFacts: {
          pageBefore: {
            origin: "https://apply.example.test",
            safePath: "/j/ROLE123",
          },
          pageAfter: {
            origin: "https://apply.example.test",
            safePath: "/j/ROLE123",
          },
          urlChanged: false,
          requestsAfterClick: [
            req({
              host: "challenges.cloudflare.com",
              path: "/cdn-cgi/challenge-platform/h/b/flow/ov1",
              status: 200,
            }),
          ],
        },
      },
      obs,
    );
    ledger.recordWait(screen, screen, 25_000, obs);
    // Second Turnstile attempt/check cycle after wait increments challengeResets.
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 120, y: 430 },
      {
        ok: true,
        observedValue: "click",
        clickFacts: {
          pageBefore: {
            origin: "https://apply.example.test",
            safePath: "/j/ROLE123",
          },
          pageAfter: {
            origin: "https://apply.example.test",
            safePath: "/j/ROLE123",
          },
          urlChanged: false,
          requestsAfterClick: [
            req({
              host: "challenges.cloudflare.com",
              path: "/turnstile/v0/f/check",
              status: 200,
            }),
          ],
        },
      },
      obs,
    );
    const refusedObs = makeObservation({
      url: "https://apply.example.test/j/ROLE123",
      origin: "https://apply.example.test",
      validationErrors: [
        "We couldn't verify your browser. Please open this page in Chrome or turn off ad blockers and try again.",
      ],
    });
    ledger.recordSubmitRejection({
      screen,
      before: obs,
      after: refusedObs,
      label: "Submit application",
      outcome: "not_submitted",
      detail: "HTTP 412 Precondition Failed",
      requests: [
        req({
          host: "apply.example.test",
          path: "/api/v1/jobs/ROLE123/apply",
          status: 412,
          finalSubmit: true,
        }),
      ],
    });

    const fact = ledger.fact(screen);
    expect(fact).toContain(
      "Challenge / CAPTCHA attempt history on this screen (data):",
    );
    const json = JSON.parse(fact.slice(fact.indexOf("{"))) as Record<
      string,
      unknown
    >;
    expect(json.challengeResets).toBe(1);
    expect(json.submitRefusals).toBe(1);
    expect(json.browserVerificationRefusals).toEqual([
      "We couldn't verify your browser. Please open this page in Chrome or turn off ad blockers and try again.",
    ]);
    expect(json.challengeStillPresent).toBe(true);
  });

  it("does not misclassify email verification failures or background GET 403s as browser-verification refusals", () => {
    const ledger = createChallengeAttemptLedger();
    const screen = "https://apply.example.test/j/EMAIL_OTP";
    const obs = makeObservation({
      url: screen,
      origin: "https://apply.example.test",
      validationErrors: [
        "Email verification failed. Please request a new code.",
      ],
    });
    ledger.recordObservation(screen, obs);
    ledger.recordSubmitRejection({
      screen,
      before: obs,
      after: obs,
      label: "Verify email",
      outcome: "not_submitted",
      detail: "Email verification failed",
      requests: [
        req({
          method: "GET",
          host: "apply.example.test",
          path: "/telemetry/ping",
          status: 403,
          finalSubmit: false,
        }),
      ],
    });
    expect(ledger.fact(screen)).toBe("");
  });

  it("grounds corroborated challenge visibility in DOM embeddedFrames across waits, tracks timed-out pointers and disabled Login clicks, and excludes non-auth Continue buttons", () => {
    const ledger = createChallengeAttemptLedger();
    const screen = "https://portal.employer.test/login/role-654";
    const loginObs = makeObservation({
      url: screen,
      origin: "https://portal.employer.test",
      embeddedFrames: [
        {
          origin: "https://www.google.com",
          name: "a-recaptcha123",
          width: 304,
          height: 78,
          crossOrigin: true,
          readable: false,
          controlCount: 0,
          actionCount: 0,
        },
      ],
      actions: [
        {
          ref: "a0",
          label: "Login",
          kind: "advance",
          visible: true,
          disabled: true,
        },
        {
          ref: "a1",
          label: "Sign in with Google",
          kind: "advance",
          visible: true,
          disabled: false,
        },
        {
          ref: "a2",
          label: "Continue with application",
          kind: "advance",
          visible: true,
          disabled: false,
        },
      ],
    });

    ledger.recordObservation(screen, loginObs);
    // Screenshot corroborates the visible reCAPTCHA frame on the login page.
    ledger.recordScreenshot(
      screen,
      loginObs,
      undefined,
      makeScreenshot([
        {
          id: "frame1",
          name: "a-recaptcha123",
          origin: "https://www.google.com",
          bounds: { x: 400, y: 380, width: 304, height: 78 },
        },
      ]),
    );
    // Refused click on disabled Login while corroborated challenge is active.
    ledger.recordClick(
      screen,
      screen,
      loginObs,
      { ref: "a0", label: "Login", disabled: true },
      undefined,
      loginObs,
      { refused: true, reason: "The control is disabled." },
    );
    // Wait drops screenshot verification, yet DOM embeddedFrames keeps challenge visible.
    ledger.recordWait(screen, screen, 25_000, loginObs);
    // Timed-out pointer action after wait still records cleanly.
    ledger.recordPointer(
      screen,
      screen,
      { action: "click", x: 520, y: 410 },
      {
        ok: false,
        error:
          "The browser pointer action timed out waiting for the page or embedded frame to respond; look at the page again.",
      },
      loginObs,
    );

    const fact = ledger.fact(screen);
    expect(fact).toContain(
      "Challenge / CAPTCHA attempt history on this screen (data):",
    );
    const json = JSON.parse(fact.slice(fact.indexOf("{"))) as Record<
      string,
      unknown
    >;
    expect(json.disabledActionClicks).toBe(1);
    expect(json.pointerActions).toBe(1);
    expect(json.failedPointerActions).toBe(1);
    expect(json.waits).toBe(1);
    expect(json.totalWaitMs).toBe(25_000);
    expect(json.challengeStillPresent).toBe(true);
    expect(json.challengeFramesInDom).toEqual([
      "embedded [a-recaptcha123] (https://www.google.com, 304x78)",
    ]);
    expect(json.disabledSubmitOrLoginControls).toEqual(["Login"]);
    expect(json.alternativeSignInControls).toEqual(["Sign in with Google"]);
    expect(json.recentEvents).toContain(
      'click "Login" -> refused (control disabled)',
    );
  });

  it("does not misclassify a passive reCAPTCHA v3 badge on an ordinary form with disabled Submit and a wait as an active challenge", () => {
    const ledger = createChallengeAttemptLedger();
    const screen = "https://careers.employer.test/apply/ordinary-form";
    const ordinaryObs = makeObservation({
      url: screen,
      origin: "https://careers.employer.test",
      bodyTextExcerpt:
        "Apply for Backend Engineer\nProtected by reCAPTCHA Privacy Policy and Terms of Service",
      embeddedFrames: [
        {
          origin: "https://www.google.com",
          name: "a-v3badge99",
          width: 256,
          height: 60,
          crossOrigin: true,
          readable: false,
          controlCount: 0,
          actionCount: 0,
        },
      ],
      actions: [
        {
          ref: "a0",
          label: "Submit application",
          kind: "final",
          visible: true,
          disabled: true,
        },
      ],
    });

    ledger.recordObservation(screen, ordinaryObs);
    ledger.recordWait(screen, screen, 3_000, ordinaryObs);
    ledger.recordClick(
      screen,
      screen,
      ordinaryObs,
      { ref: "a0", label: "Submit application", disabled: true },
      undefined,
      ordinaryObs,
      { refused: true, reason: "The control is disabled." },
    );

    expect(ledger.fact(screen)).toBe("");
  });
});
