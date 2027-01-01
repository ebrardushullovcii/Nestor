import { describe, expect, test, vi } from "vitest";
import { createModelRequestUsage } from "./model-request-usage";

describe("createModelRequestUsage", () => {
  test("skips input-body serialization when the provider reports prompt_tokens", () => {
    const stringifySpy = vi.spyOn(JSON, "stringify");
    try {
      const tracker = createModelRequestUsage(
        {
          url: "https://api.example.test/v1/responses",
          apiMode: "responses",
          purpose: "apply",
          body: {
            model: "test-model",
            input: [{ role: "user", content: "x".repeat(50_000) }],
          },
        },
        0,
      );
      expect(stringifySpy).not.toHaveBeenCalled();

      tracker.observe({
        usage: {
          input_tokens: 1200,
          output_tokens: 80,
          input_tokens_details: { cached_tokens: 900 },
        },
      });
      const { event } = tracker.finish("completed");

      expect(stringifySpy).not.toHaveBeenCalled();
      expect(event.inputTokens).toBe(1200);
      expect(event.outputTokens).toBe(80);
      expect(event.cachedInputTokens).toBe(900);
      expect(event.estimated).toBeUndefined();
    } finally {
      stringifySpy.mockRestore();
    }
  });

  test("lazily estimates input tokens when the provider omits prompt_tokens", () => {
    const tracker = createModelRequestUsage(
      {
        url: "https://api.example.test/v1/chat/completions",
        apiMode: "chat_completions",
        purpose: "apply",
        body: {
          model: "test-model",
          messages: [{ role: "user", content: "hello world" }],
        },
      },
      0,
    );
    tracker.observe({
      choices: [{ delta: { content: "hi there" } }],
    });
    const { event } = tracker.finish("completed");

    expect(event.estimated?.calls).toBe(1);
    expect(event.estimated?.inputTokens).toBeGreaterThan(0);
    expect(event.estimated?.outputTokens).toBe(2);
  });

  test("tracks output_item.done byte totals incrementally without double-counting updates", () => {
    const tracker = createModelRequestUsage(
      {
        url: "https://api.example.test/v1/responses",
        apiMode: "responses",
        purpose: "apply",
        body: { model: "test-model", input: [] },
      },
      0,
    );
    tracker.observe({
      type: "response.output_item.done",
      item: { id: "item_1", arguments: "12345678" },
    });
    tracker.observe({
      type: "response.output_item.done",
      item: { id: "item_1", arguments: "123456789012" },
    });
    tracker.observe({
      type: "response.output_item.done",
      item: { id: "item_2", content: [{ text: "abcd" }] },
    });
    const { event } = tracker.finish("completed");
    expect(event.estimated?.outputTokens).toBe(4);
  });
});

test("vision estimates match serialized bytes for inline images, Unicode and escaped text", () => {
  const url = "data:image/png;base64," + "A+/=".repeat(10000);
  const messages = [
    {
      role: "user",
      content: [
        { image_url: { url } },
        { image_url: url },
        { text: '🎙️ "Résumé"' },
        { url: 'https://example.test/\n"é' },
      ],
    },
  ];
  const tracker = createModelRequestUsage(
    {
      url: "https://example.test",
      apiMode: "chat_completions",
      purpose: "live_assistant_answer",
      body: { messages },
    },
    0,
  );
  expect(tracker.finish("completed").event.estimated?.inputTokens).toBe(
    Math.ceil(Buffer.byteLength(JSON.stringify({ messages })) / 4),
  );
});
