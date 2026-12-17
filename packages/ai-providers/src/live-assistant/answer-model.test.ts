import { describe, expect, test, vi } from "vitest";

import { createLiveAnswerModel } from "./answer-model";

function sseResponse(events: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events)
        controller.enqueue(encoder.encode(`data: ${event}\n\n`));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

const chunk = (content: string) =>
  JSON.stringify({ choices: [{ delta: { content } }] });

describe("createLiveAnswerModel", () => {
  test("streams text deltas and sends images with the low-effort route", async () => {
    let body = "";
    const fetchImpl = vi.fn((...args: Parameters<typeof fetch>) => {
      body = typeof args[1]?.body === "string" ? args[1].body : "";
      return Promise.resolve(
        sseResponse([chunk("Use "), chunk("a queue."), "[DONE]"]),
      );
    });
    const model = createLiveAnswerModel({
      apiKey: "test",
      baseUrl: "https://gateway.example/v1",
      model: "fast-model",
      apiMode: "chat_completions",
      reasoningEffort: "low",
      fetchImpl,
    });
    const deltas: string[] = [];
    const text = await model.answer({
      conversationKey: "session-1",
      system: "Answer briefly.",
      messages: [
        {
          role: "user",
          text: "What is on screen?",
          images: Array.from({ length: 6 }, (_, i) => ({
            name: "screen.png",
            mimeType: "image/png",
            bytes: new Uint8Array([9, 1, 2, 3 + i, 8]).subarray(1, 4),
          })),
        },
      ],
      signal: new AbortController().signal,
      onText: (delta) => deltas.push(delta),
    });

    expect(text).toBe("Use a queue.");
    expect(deltas).toEqual(["Use ", "a queue."]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(body).toContain('"model":"fast-model"');
    expect(body).toContain("data:image/png;base64,AQID");
    expect(body.match(/data:image\/png;base64,/g)).toHaveLength(6);
    expect(body).toContain("Answer briefly.");
  });
});

test("uses a stable opaque cache key only for supported OpenAI endpoints", async () => {
  const keys: (string | undefined)[] = [];
  const fetchImpl = vi.fn((...args: Parameters<typeof fetch>) => {
    const raw = args[1]?.body;
    if (typeof raw !== "string") throw new Error("Expected JSON");
    const body = JSON.parse(raw) as {
      prompt_cache_key?: string;
    };
    keys.push(body.prompt_cache_key);
    return Promise.resolve(sseResponse([chunk("done"), "[DONE]"]));
  });
  for (const [host, conversationKey] of [
    ["api.openai.com", "first"],
    ["api.openai.com", "first"],
    ["api.openai.com", "second"],
    ["gateway.example", "first"],
  ] as const) {
    const model = createLiveAnswerModel({
      apiKey: "test",
      model: "test",
      baseUrl: "https://" + host + "/v1",
      apiMode: "chat_completions",
      reasoningEffort: "low",
      fetchImpl,
    });
    await model.answer({
      system: "A",
      messages: [{ role: "user", text: "B" }],
      conversationKey,
      signal: new AbortController().signal,
      onText: () => {},
    });
  }
  expect(keys[0]).toMatch(/^ses_/);
  expect(keys[0]).not.toContain("first");
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(keys[3]).toBeUndefined();
});
