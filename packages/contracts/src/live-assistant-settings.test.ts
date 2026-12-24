import { expect, test } from "vitest";
import { getAiProviderPreset } from "./ai-settings";
import { LiveAssistantSettingsSchema } from "./live-assistant/settings";

test("new calls follow the OpenCode Go preset without migrating saved model choices", () => {
  const { answer } = LiveAssistantSettingsSchema.parse({});
  expect(answer.providerId).toBe("opencode_go");
  expect(answer.model).toBe(
    getAiProviderPreset(answer.providerId).defaultModel,
  );
  expect(answer.model).not.toBe("muse-ember-1.1-free");
  const saved = LiveAssistantSettingsSchema.parse({
    answer: { model: "muse-ember-1.1-free" },
  });
  expect(saved.answer.model).toBe("muse-ember-1.1-free");
});

test("one answer mode never sends pictures more freely than the old two did", () => {
  const read = (mode: string, visuals: string) => {
    const { questions } = LiveAssistantSettingsSchema.parse({
      questions: { mode, visuals },
    });
    return [questions.mode, questions.screenQuestions];
  };
  for (const mode of ["automatic", "suggest", "manual"]) {
    expect(read(mode, "off")).toEqual([mode, false]);
    expect(read(mode, "automatic")).toEqual([mode, true]);
  }
  // A press for pictures stays a press, or pictures stay off.
  expect(read("automatic", "suggest")).toEqual(["automatic", false]);
  expect(read("suggest", "suggest")).toEqual(["suggest", true]);
  expect(read("manual", "suggest")).toEqual(["manual", true]);
});

test("settings with retired switches still load", () => {
  const saved = LiveAssistantSettingsSchema.parse({
    questions: { mode: "suggest", followShare: true, checkViews: true },
    popup: { layer: true },
  });
  expect(saved.questions.mode).toBe("suggest");
  expect(saved.questions).not.toHaveProperty("followShare");
});
