import { expect, test, vi } from "vitest";
import { resolveAssistantModelRouteFromEnvironment } from "@nestor/ai-providers";
import { createAssistantModelHandle } from "./model-handle";

test("assistant replies and compaction summaries leave the output allowance to the model route", async () => {
  const resolved = resolveAssistantModelRouteFromEnvironment({
    NESTOR_AI_API_KEY: "synthetic-key",
  });
  if (!resolved.available) throw new Error("Synthetic route unavailable");
  const chat = vi
    .spyOn(resolved.route.client, "chatWithTools")
    .mockResolvedValue({ content: "Done" });
  const handle = createAssistantModelHandle(resolved.route);
  await handle.createModel("conversation").chatWithTools([], []);
  await handle.summarize!("conversation", "Summarize");
  expect(chat).toHaveBeenCalledTimes(2);
  for (const [, , options] of chat.mock.calls)
    expect(options).not.toHaveProperty("maxOutputTokens");
  expect(handle.capabilities.reservedOutputTokens).toBe(12_000);
  expect(resolved.route.capabilities).not.toHaveProperty("maxOutputTokens");
});

test("assistant model handle passes stableSystem when a static system prompt is supplied", async () => {
  const resolved = resolveAssistantModelRouteFromEnvironment({
    NESTOR_AI_API_KEY: "synthetic-key",
  });
  if (!resolved.available) throw new Error("Synthetic route unavailable");
  const chat = vi
    .spyOn(resolved.route.client, "chatWithTools")
    .mockResolvedValue({ content: "Done" });
  const handle = createAssistantModelHandle(resolved.route);
  const systemPrompt = "Static assistant instructions.";
  await handle
    .createModel("conv-cache")
    .chatWithTools(
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: "Find remote roles." },
      ],
      [],
    );
  expect(chat).toHaveBeenCalledTimes(1);
  expect(chat.mock.calls[0]?.[2]).toMatchObject({
    conversationKey: "assistant:conv-cache",
    stableSystem: systemPrompt,
  });
});
