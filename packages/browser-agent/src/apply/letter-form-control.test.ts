import { describe, expect, test } from "vitest";

import { letterFormControl } from "./policy-executor";
import type { ApplyFormControl } from "./types";

/**
 * The letter writer is told what the page itself says about the field the
 * letter answers: its question, help text and character limit. Code never
 * shortens the letter; the writer gets the limit as a fact.
 */

function control(overrides: Partial<ApplyFormControl> = {}): ApplyFormControl {
  return {
    ref: "c4",
    kind: "long_text",
    label: "Why do you want to work at Northfield?",
    groupLabel: "",
    placeholder: "",
    required: true,
    disabled: false,
    readOnly: false,
    visible: true,
    value: "",
    checked: false,
    options: [],
    selectedOptionLabel: "",
    invalid: false,
    validationMessage: "",
    questionKind: "cover_letter",
    answerControlType: "text",
    answered: false,
    ...overrides,
  };
}

describe("letterFormControl", () => {
  test("carries the question, help text and limit the page shows", () => {
    const field = letterFormControl(
      control({ hint: "Plain text, no links", maxLength: 2000 }),
    );
    expect(field.ref).toBe("c4");
    expect(field.question).toContain("Why do you want to work at Northfield?");
    expect(field.hint).toBe("Plain text, no links");
    expect(field.maxLength).toBe(2000);
  });

  test("a file field still names its question, and absent facts stay absent", () => {
    const field = letterFormControl(
      control({ kind: "file", label: "Cover letter", maxLength: 0, hint: "  " }),
    );
    expect(field).toEqual({ ref: "c4", question: "Cover letter" });
  });
});
