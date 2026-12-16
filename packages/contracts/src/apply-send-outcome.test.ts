import { expect, test } from "vitest";
import {
  ApplyAlreadyAppliedSchema,
  ApplyFinishSendOutcomeSchema,
  ApplyPersonRequestSchema,
  ApplySendOutcomeDecisionSchema,
  ApplySiteQuotaReachedSchema,
  doesSiteQuotaCooldownApply,
  formatSiteQuotaCooldownReason,
  SiteQuotaCooldownSchema,
} from "./apply-send-outcome";

test("accepts employer evidence with or without an application date", () => {
  expect(
    ApplyAlreadyAppliedSchema.parse({
      evidence: " Application already received ",
    }),
  ).toEqual({
    evidence: "Application already received",
  });
  expect(
    ApplyAlreadyAppliedSchema.parse({
      evidence: "You applied on Nov 28",
      appliedDate: "Nov 28",
    }),
  ).toEqual({
    evidence: "You applied on Nov 28",
    appliedDate: "Nov 28",
  });
  expect(ApplyAlreadyAppliedSchema.safeParse({ evidence: " " }).success).toBe(
    false,
  );
});

test.each([{ ref: "c6" }, { refs: ["c3", "c7"], question: "Which location?" }])(
  "accepts explicit consolidation for a field or group",
  (field) => {
    const item = {
      ...field,
      existingQuestionId: 7,
      consolidateQuestionIds: [8, 9],
    };
    expect(ApplyPersonRequestSchema.parse(item)).toEqual(item);
  },
);

test("requires a surviving question ID and positive integer duplicate IDs", () => {
  const group = { refs: ["c3", "c7"], question: "Which location?" };
  expect(
    ApplyPersonRequestSchema.safeParse({
      ...group,
      consolidateQuestionIds: [8],
    }).success,
  ).toBe(false);
  expect(
    ApplyPersonRequestSchema.safeParse({
      ref: "c6",
      consolidateQuestionIds: [8],
    }).success,
  ).toBe(false);
  expect(
    ApplyPersonRequestSchema.safeParse({
      ref: "c6",
      existingQuestionId: 7,
      consolidateQuestionIds: [0],
    }).success,
  ).toBe(false);
});

test("accepts { ref, question } with or without existingQuestionId and rejects blank question", () => {
  expect(
    ApplyPersonRequestSchema.parse({
      ref: "c156",
      question: "  Have you previously worked for this employer? ",
    }),
  ).toEqual({
    ref: "c156",
    question: "Have you previously worked for this employer?",
  });
  expect(
    ApplyPersonRequestSchema.parse({
      ref: "c156",
      question: "Have you previously worked for this employer?",
      existingQuestionId: 12,
      consolidateQuestionIds: [13],
    }),
  ).toEqual({
    ref: "c156",
    question: "Have you previously worked for this employer?",
    existingQuestionId: 12,
    consolidateQuestionIds: [13],
  });
  expect(
    ApplyPersonRequestSchema.safeParse({
      ref: "c156",
      question: "   ",
    }).success,
  ).toBe(false);
});

test("ApplySiteQuotaReachedSchema supports platform/employer/unknown scope, >336h windows, and legacy aliases", () => {
  expect(
    ApplySiteQuotaReachedSchema.parse({
      origin: "https://ats.example.test",
      quote: "Alpha Corp allows 2 applications in 90 days.",
      scope: "employer",
      employer: "Alpha Corp",
      resetKind: "rolling_window",
      cooldownHours: 2160,
      resetHint: "2 applications in 90 days",
    }),
  ).toMatchObject({
    scope: "employer",
    employer: "Alpha Corp",
    resetKind: "rolling_window",
    cooldownHours: 2160,
  });

  // Omitted scope defaults to unknown (never platform).
  expect(
    ApplySiteQuotaReachedSchema.parse({
      origin: "https://ats.example.test",
      quote: "Limit reached",
    }).scope,
  ).toBe("unknown");

  // Legacy aliases normalize to platform.
  expect(
    ApplySiteQuotaReachedSchema.parse({
      origin: "https://board.example.test",
      quote: "10 applications per week",
      scope: "account",
      cooldownHours: 168,
    }).scope,
  ).toBe("platform");
  expect(
    ApplySiteQuotaReachedSchema.parse({
      origin: "https://board.example.test",
      quote: "10 applications per week",
      scope: "site",
      cooldownHours: 168,
    }).scope,
  ).toBe("platform");
});

test("doesSiteQuotaCooldownApply enforces platform vs employer vs unknown scope without freezing unrelated or unknown employers", () => {
  const origin = "https://ats.example.test";
  const otherOrigin = "https://other.example.test";
  const platform = { origin, scope: "platform" as const, employerKey: "" };
  const alphaEmployer = {
    origin,
    scope: "employer" as const,
    employerKey: "alpha",
  };
  const alphaUnknown = {
    origin,
    scope: "unknown" as const,
    employerKey: "alpha",
  };
  const unknownEmployer = {
    origin,
    scope: "unknown" as const,
    employerKey: "",
  };

  expect(doesSiteQuotaCooldownApply(platform, { origin, company: "Beta Labs" })).toBe(true);
  expect(doesSiteQuotaCooldownApply(platform, { origin, company: "" })).toBe(true);
  expect(doesSiteQuotaCooldownApply(platform, { origin: otherOrigin, company: "Beta Labs" })).toBe(false);

  expect(doesSiteQuotaCooldownApply(alphaEmployer, { origin, company: "Alpha Corp" })).toBe(true);
  expect(doesSiteQuotaCooldownApply(alphaEmployer, { origin, company: "Alpha Inc." })).toBe(true);
  expect(doesSiteQuotaCooldownApply(alphaEmployer, { origin, company: "Beta Labs" })).toBe(false);
  expect(doesSiteQuotaCooldownApply(alphaEmployer, { origin, company: "" })).toBe(false);
  expect(doesSiteQuotaCooldownApply(alphaEmployer, { origin: otherOrigin, company: "Alpha Corp" })).toBe(false);

  expect(doesSiteQuotaCooldownApply(alphaUnknown, { origin, company: "Alpha Corp" })).toBe(true);
  expect(doesSiteQuotaCooldownApply(alphaUnknown, { origin, company: "Beta Labs" })).toBe(false);
  expect(doesSiteQuotaCooldownApply(alphaUnknown, { origin, company: "" })).toBe(false);

  expect(doesSiteQuotaCooldownApply(unknownEmployer, { origin, company: "Alpha Corp" })).toBe(false);
  expect(doesSiteQuotaCooldownApply(unknownEmployer, { origin, company: "Beta Labs" })).toBe(false);
  expect(doesSiteQuotaCooldownApply(unknownEmployer, { origin, company: "" })).toBe(false);
});

test("formatSiteQuotaCooldownReason distinguishes observed resets from rolling limits and unknown resets", () => {
  const rolling = SiteQuotaCooldownSchema.parse({
    origin: "https://board.example.test",
    quote: "10 applications per week",
    scope: "platform",
    resetKind: "rolling_window",
    resetAt: null,
    resetHint: "10 applications per week",
    windowHours: 168,
    recordedAt: "2026-12-13T12:00:00.000Z",
    expiresAt: "2026-12-20T12:00:00.000Z",
  });
  const rollingMsg = formatSiteQuotaCooldownReason(rolling);
  expect(rollingMsg).toContain("rolling limit, exact reset unknown");
  expect(rollingMsg).not.toContain("2026-12-20T12:00:00.000Z");

  const observed = SiteQuotaCooldownSchema.parse({
    origin: "https://ats.example.test",
    quote: "Alpha Corp limit reached",
    scope: "employer",
    employer: "Alpha Corp",
    employerKey: "alpha",
    resetKind: "observed_reset",
    resetAt: "2026-12-21T00:00:00.000Z",
    resetHint: null,
    windowHours: null,
    recordedAt: "2026-12-13T12:00:00.000Z",
    expiresAt: "2026-12-21T00:00:00.000Z",
  });
  expect(formatSiteQuotaCooldownReason(observed)).toContain(
    "for Alpha Corp on ats.example.test",
  );
  expect(formatSiteQuotaCooldownReason(observed)).toContain(
    "resets 2026-12-21T00:00:00.000Z",
  );

  const unknown = SiteQuotaCooldownSchema.parse({
    origin: "https://ats.example.test",
    quote: "Limit reached",
    scope: "unknown",
    employer: "Alpha Corp",
    employerKey: "alpha",
    resetKind: "unknown",
    resetAt: null,
    resetHint: null,
    windowHours: null,
    recordedAt: "2026-12-13T12:00:00.000Z",
    expiresAt: "2026-12-14T12:00:00.000Z",
  });
  expect(formatSiteQuotaCooldownReason(unknown)).toContain("scope unclear");
  expect(formatSiteQuotaCooldownReason(unknown)).toContain("reset time unknown");
});

test("ApplySendOutcomeDecisionSchema accepts receiptCheck only for uncertain outcomes with offset timestamps", () => {
  expect(
    ApplySendOutcomeDecisionSchema.parse({
      sendCallId: "send-1",
      outcome: "uncertain",
      evidence: "Application scheduled for 12:21 PM with Undo window.",
      receiptCheck: {
        checkAt: "2026-12-14T12:21:15+01:00",
        reason: "Application scheduled until 12:21 PM",
      },
    }),
  ).toEqual({
    sendCallId: "send-1",
    outcome: "uncertain",
    evidence: "Application scheduled for 12:21 PM with Undo window.",
    receiptCheck: {
      checkAt: "2026-12-14T12:21:15+01:00",
      reason: "Application scheduled until 12:21 PM",
    },
  });

  expect(
    ApplyFinishSendOutcomeSchema.parse({
      outcome: "uncertain",
      evidence: "Scheduled release at 11:21Z",
      receiptCheck: { checkAt: "2026-12-14T11:21:15Z" },
    }),
  ).toEqual({
    outcome: "uncertain",
    evidence: "Scheduled release at 11:21Z",
    receiptCheck: { checkAt: "2026-12-14T11:21:15Z" },
  });

  for (const outcome of ["confirmed", "failed", "waiting"] as const) {
    expect(
      ApplySendOutcomeDecisionSchema.safeParse({
        sendCallId: "send-1",
        outcome,
        evidence: "Some observation",
        receiptCheck: { checkAt: "2026-12-14T11:21:15Z" },
      }).success,
    ).toBe(false);
  }

  expect(
    ApplySendOutcomeDecisionSchema.safeParse({
      sendCallId: "send-1",
      outcome: "uncertain",
      evidence: "Missing offset",
      receiptCheck: { checkAt: "2026-12-14T12:21:15" },
    }).success,
  ).toBe(false);
});
