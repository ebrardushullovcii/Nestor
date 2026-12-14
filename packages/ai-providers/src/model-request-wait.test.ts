import { describe, expect, test, vi } from "vitest";
import {
  finishModelRequestProgress,
  recordModelRequestEvent,
  recordModelRequestProgress,
  withModelProviderProgress,
  withModelRequestWait,
  type ModelRequestWait,
} from "./model-request-events";
import {
  performModelRequest,
  resetModelCredentialRejections,
} from "./model-request-transport";

const baseInput = {
  url: "https://gateway.example/v1/chat/completions",
  headers: { Authorization: "Bearer wait-test" },
  body: { model: "wait-model", messages: [] },
  apiMode: "chat_completions" as const,
  retryBaseDelayMs: 1,
  retryMaxDelayMs: 5,
};

function streamResponse(
  events: readonly string[],
  options: { holdAfter?: Promise<void> } = {},
): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const [index, event] of events.entries()) {
          controller.enqueue(encoder.encode(`data: ${event}\n\n`));
          if (index === 0 && options.holdAfter) await options.holdAfter;
        }
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

describe("model request wait status", () => {
  test("reconnecting holds through the retried attempt until the model streams output", async () => {
    resetModelCredentialRejections();
    const log: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockImplementationOnce(() =>
        Promise.resolve(
          streamResponse(
            [
              '{"choices":[{"delta":{"content":"Ready"}}]}',
              '{"choices":[{"delta":{},"finish_reason":"stop"}]}',
              "[DONE]",
            ],
            { holdAfter: held },
          ),
        ),
      );
    const booleans: boolean[] = [];
    const pending = withModelRequestWait(
      (wait) => log.push(`wait:${wait}`),
      () =>
        withModelProviderProgress(
          (waiting) => booleans.push(waiting),
          () =>
            performModelRequest({
              ...baseInput,
              fetchImpl,
              onStreamEvent: (event) => {
                if (
                  event.type === "attempt_started" ||
                  event.type === "text_delta"
                )
                  log.push(`${event.type}`);
                if (event.type === "text_delta") release();
              },
            }),
        ),
    );
    await expect(pending).resolves.toMatchObject({
      choices: [{ message: { content: "Ready" } }],
    });
    expect(log).toEqual([
      // Sent, nothing from the model yet.
      "wait:waiting",
      "attempt_started",
      "wait:reconnecting",
      "attempt_started",
      // Cleared by real model output, before the answer is handed on.
      "wait:null",
      "text_delta",
    ]);
    // The boolean observer keeps its meaning: a backoff wait (when the
    // jittered delay is above zero) until the attempt starts, never the
    // in-flight attempt itself.
    expect(booleans.at(-1) ?? false).toBe(false);
    expect(booleans.filter(Boolean).length).toBeLessThanOrEqual(1);
  });

  test("a sent request and a shared Retry-After wait read as waiting; Stop clears both", async () => {
    resetModelCredentialRejections();
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: "rate limit" } }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "60" },
        }),
      );
      const seen: (ModelRequestWait | null)[] = [];
      const controller = new AbortController();
      const first = withModelRequestWait(
        (wait) => seen.push(wait),
        () =>
          performModelRequest({
            ...baseInput,
            fetchImpl,
            signal: controller.signal,
          }),
      );
      const firstSettled = first.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(10);
      expect(seen).toEqual(["waiting", "reconnecting"]);

      // A second call on the same route waits for the shared Retry-After.
      const second: (ModelRequestWait | null)[] = [];
      const secondController = new AbortController();
      const other = withModelRequestWait(
        (wait) => second.push(wait),
        () =>
          performModelRequest({
            ...baseInput,
            fetchImpl,
            signal: secondController.signal,
          }),
      ).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(10);
      expect(second).toEqual(["waiting"]);
      expect(fetchImpl).toHaveBeenCalledOnce();

      controller.abort();
      secondController.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await firstSettled).toMatchObject({ name: "AbortError" });
      expect(await other).toMatchObject({ name: "AbortError" });
      expect(seen).toEqual(["waiting", "reconnecting", null]);
      expect(second).toEqual(["waiting", null]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("concurrent requests: reconnecting first, then waiting, null when all progressed or ended", () => {
    const seen: (ModelRequestWait | null)[] = [];
    const booleans: boolean[] = [];
    const a = {};
    const b = {};
    const c = {};
    withModelRequestWait(
      (wait) => seen.push(wait),
      () =>
        withModelProviderProgress(
          (waiting) => booleans.push(waiting),
          () => {
            recordModelRequestEvent({ type: "attempt_started", attempt: 0 }, c);
            recordModelRequestEvent({ type: "waiting", delayMs: 1_000 }, a);
            recordModelRequestEvent(
              {
                type: "retry_scheduled",
                attempt: 0,
                delayMs: 1_000,
                reason: "network",
                detail: "fetch failed",
              },
              b,
            );
            // The backoff wait of a reconnecting request stays reconnecting.
            recordModelRequestEvent({ type: "waiting", delayMs: 1_000 }, b);
            recordModelRequestEvent({ type: "attempt_started", attempt: 1 }, b);
            recordModelRequestProgress(c);
            recordModelRequestProgress(b);
            recordModelRequestEvent({ type: "attempt_started", attempt: 0 }, a);
            finishModelRequestProgress(a);
            finishModelRequestProgress(b);
          },
        ),
    );
    expect(seen).toEqual(["waiting", "reconnecting", "waiting", null]);
    // Unchanged boolean: only `waiting` events count, until an attempt starts.
    expect(booleans).toEqual([true, false]);
  });

  test("events outside a wait scope report nothing", () => {
    expect(() =>
      recordModelRequestEvent({ type: "waiting", delayMs: 1 }, {}),
    ).not.toThrow();
  });
});
