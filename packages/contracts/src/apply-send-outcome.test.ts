import { expect, test } from "vitest";
import { ApplyPersonRequestSchema } from "./apply-send-outcome";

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
      existingQuestionId: 7,
      consolidateQuestionIds: [0],
    }).success,
  ).toBe(false);
});
