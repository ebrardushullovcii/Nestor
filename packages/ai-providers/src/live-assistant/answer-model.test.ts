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
          images: [
            {
              name: "screen.png",
              mimeType: "image/png",
              bytes: new Uint8Array([1, 2, 3]),
            },
          ],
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
    expect(body).toContain("Answer briefly.");
  });
});
