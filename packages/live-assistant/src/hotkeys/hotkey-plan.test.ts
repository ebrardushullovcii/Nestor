import { describe, expect, test } from "vitest";

import { planHotkeys } from "./hotkey-plan";

describe("planHotkeys", () => {
  test("reports invalid and duplicate accelerators and binds the rest", () => {
    const { bindings, conflicts } = planHotkeys({
      answer_now: "Alt+Shift+A",
      screenshot_and_answer: "Shift+Alt+A",
      toggle_pause: "P",
      toggle_layer: null,
      toggle_popup: "Alt+Shift+H",
      send_suggestion: "Alt+Shift+Enter",
      dismiss_suggestion: null,
    });
    expect(bindings.map((binding) => binding.action)).toEqual([
      "answer_now",
      "toggle_popup",
      "send_suggestion",
    ]);
    expect(
      conflicts.map((conflict) => [conflict.action, conflict.reason]),
    ).toEqual([
      ["screenshot_and_answer", "duplicate"],
      ["toggle_pause", "invalid"],
    ]);
  });
});
