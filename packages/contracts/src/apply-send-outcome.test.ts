import { expect, test } from "vitest";
import {
  ApplyAlreadyAppliedSchema,
  ApplyPersonRequestSchema,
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
