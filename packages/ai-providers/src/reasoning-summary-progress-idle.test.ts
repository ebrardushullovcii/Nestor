import { afterEach, expect, test, vi } from "vitest";
import { runAgentLoop } from "@nestor/agent-runtime";
import { resetAiAccessForTests } from "./ai-provider-access-failure";
import {
  REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS,
  resolveModelProgressIdleTimeoutMs,
} from "./model-request-transport";
import { createJobFinderAiClientFromEnvironment } from "./openai-compatible";

afterEach(() => {
  resetAiAccessForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const headers = { "content-type": "text/event-stream" };
const reasoning =
  'data: {"choices":[{"delta":{"reasoning_content":"Thinking"}}]}\n\n';
const heartbeat = ": keepalive\n\n";
const done =
  'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

test("reasoning-summary streams get a 90s progress clock; explicit overrides win and other routes keep the socket clock", () => {
  expect(REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS).toBe(90_000);
  expect(resolveModelProgressIdleTimeoutMs({ reasoningSummary: true })).toBe(
    90_000,
  );
  expect(
    resolveModelProgressIdleTimeoutMs({ reasoningSummary: false }),
  ).toBeUndefined();
  // NESTOR_AI_IDLE_TIMEOUT_MS
  expect(
    resolveModelProgressIdleTimeoutMs({
      reasoningSummary: true,
      idleTimeoutMs: 400_000,
    }),
  ).toBe(400_000);
  // NESTOR_AI_SEARCH_MODEL_PROGRESS_IDLE_TIMEOUT_MS
  expect(
    resolveModelProgressIdleTimeoutMs({
      reasoningSummary: true,
      idleTimeoutMs: 400_000,
      modelProgressIdleTimeoutMs: 150_000,
    }),
  ).toBe(150_000);
});

/**
 * Drives an Apply-shaped turn: the agent loop with Apply's 300s model idle
 * ceiling, a streamed route, and a scripted first connection.
 */
async function runApplyTurn(script: readonly (readonly [number, string])[]) {
  vi.useFakeTimers();
  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const cancelled = vi.fn();
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(() =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start: (started) => {
              stream = started;
            },
            cancel: cancelled,
          }),
          { headers },
        ),
      ),
    )
    .mockImplementationOnce(() =>
      Promise.resolve(new Response(done, { headers })),
    );
  const client = createJobFinderAiClientFromEnvironment({
    NESTOR_AI_BASE_URL: "https://provider.invalid/v1",
    NESTOR_AI_API_KEY: "SYNTHETIC_TOKEN",
    NESTOR_AI_MODEL: "fixture",
    NESTOR_AI_API_MODE: "chat_completions",
  });
  const pending = runAgentLoop({
    messages: [{ role: "user", content: "SYNTHETIC_APPLY_PROMPT" }],
    model: {
      chatWithTools: (messages, tools, options) =>
        client.chatWithTools!(messages, tools, {
          ...options,
          reasoningTask: "apply",
        }),
    },
    tools: [],
    subjectLabel: "apply",
    ceilings: { modelIdleTimeoutMs: 300_000 },
    staleToolResultChars: null,
    supersededContentOnReconnect: () => [],
    onReplyWithoutTool: (reason) =>
      Promise.resolve({
        kind: "finish",
        finish: { reason, stuck: false, needsPerson: false, data: {} },
      }),
  });
  await vi.advanceTimersByTimeAsync(0);
  let elapsed = 0;
  for (const [at, chunk] of script) {
    await vi.advanceTimersByTimeAsync(at - elapsed);
    if (fetch.mock.calls.length > 1) break;
    stream.enqueue(encoder.encode(chunk));
    if (chunk === done) stream.close();
    elapsed = at;
  }
  return { pending, fetch, cancelled, elapsed };
}

test("an Apply stream with only SSE heartbeats and no model progress reconnects at 90s, not 300s", async () => {
  const { pending, fetch, cancelled, elapsed } = await runApplyTurn([
    [20_000, heartbeat],
    [40_000, heartbeat],
    [60_000, heartbeat],
    [80_000, heartbeat],
  ]);
  // Still on the first connection just before 90s without model progress.
  await vi.advanceTimersByTimeAsync(90_000 - elapsed - 1);
  expect(fetch).toHaveBeenCalledOnce();
  expect(cancelled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(cancelled).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect((await pending).ending).toBe("finished");
  expect(vi.getTimerCount()).toBe(0);
});

test("a long Apply stream that sends a reasoning delta every 15s finishes on one connection", async () => {
  const script: [number, string][] = [];
  for (let at = 15_000; at <= 600_000; at += 15_000)
    script.push([at, at % 45_000 === 0 ? heartbeat : reasoning]);
  script.push([610_000, done]);
  const { pending, fetch, cancelled } = await runApplyTurn(script);
  await vi.advanceTimersByTimeAsync(0);
  expect((await pending).ending).toBe("finished");
  expect(fetch).toHaveBeenCalledOnce();
  expect(cancelled).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
