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
