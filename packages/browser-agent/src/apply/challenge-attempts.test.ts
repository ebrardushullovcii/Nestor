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

    // Click checkbox -> opens image grid (reload + payload counted once for this action).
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
      challengeReloads: 2,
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

    // Even with hidden Site verification response, clicking outside any challenge frame
    // with no challenge requests or page signals does not emit false history.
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
});
