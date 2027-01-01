import { afterEach, expect, test, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgentLoop } from "@nestor/agent-runtime";
import { performModelRequest } from "./model-request-transport";
import {
  aiAccessStatus,
  resetAiAccessForTests,
} from "../provider-routing/ai-provider-access-failure";
import { createJobFinderAiClientFromEnvironment } from "../openai-compatible";

afterEach(() => {
  resetAiAccessForTests();
  expect(aiAccessStatus()).toBe("unknown");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
test("transport records the effective streamed request and reported model without credentials or reasoning", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-provider-trace-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    let sent = "";
    const payload = {
      model: "reported-model",
      choices: [
        {
          delta: { content: "visible", reasoning_content: "PRIVATE_THOUGHT" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 3 },
    };
    const response = await performModelRequest({
      url: "https://provider.invalid/v1/chat/completions",
      apiMode: "chat_completions",
      headers: { Authorization: "Bearer SECRET_KEY" },
      body: {
        model: "requested-model",
        reasoning_effort: "high",
        messages: [{ role: "system", content: "exact system" }],
        tools: [],
      },
      fetchImpl: vi.fn(
        (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          sent = typeof init?.body === "string" ? init.body : "";
          return Promise.resolve(
            new Response(
              `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`,
              { headers: { "content-type": "text/event-stream" } },
            ),
          );
        },
      ),
    });
    expect(response.choices?.[0]?.message?.content).toBe("visible");
    const raw = readdirSync(dir)
      .map((f) => readFileSync(path.join(dir, f), "utf8"))
      .join("");
    type Recorded = {
      event: string;
      request?: unknown;
      model?: string;
      response?: { choices?: { message?: { content?: string } }[] };
    };
    const events = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Recorded);
    expect(events.find((e) => e.event === "provider_request")?.request).toEqual(
      JSON.parse(sent) as unknown,
    );
    expect(events.find((e) => e.event === "provider_reported")?.model).toBe(
      "reported-model",
    );
    expect(
      events.find((e) => e.event === "provider_response")?.response
        ?.choices?.[0]?.message?.content,
    ).toBe("visible");
    expect(raw).not.toContain("SECRET_KEY");
    expect(raw).not.toContain("PRIVATE_THOUGHT");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const headers = { "content-type": "text/event-stream" };

test("OpenCode billing failures keep the actionable link and redact its workspace in provider traces", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-provider-trace-"));
  const workspace = "wrk_Test123";
  const message = `Insufficient balance. Visit https://opencode.ai/console/${workspace}/billing.`;
  try {
    vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
    await expect(
      performModelRequest({
        url: "https://opencode.ai/zen/v1/chat/completions",
        apiMode: "chat_completions",
        headers: {},
        body: { model: "fixture", messages: [] },
        fetchImpl: () =>
          Promise.resolve(
            Response.json({ error: { message } }, { status: 402 }),
          ),
      }),
    ).rejects.toThrow(message);
    const raw = readFileSync(
      path.join(dir, `events-${process.pid}.jsonl`),
      "utf8",
    );
    expect(raw).not.toContain(workspace);
    expect(raw).toContain(
      "https://opencode.ai/console/[redacted-workspace]/billing.",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
const done =
  'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const reasoning =
  'data: {"choices":[{"delta":{"reasoning_content":"Thinking"}}]}\n\n';
const heartbeat = ": keepalive\n\n";

interface SearchConnectionScenario {
  scenario: string;
  chunks: readonly (readonly [number, string])[];
  deltaTimes?: readonly [number, number];
  heartbeatCount: number;
  idle?: { at: number; reason: string };
  progressOverride?: number;
  stop?: boolean;
}

test.each<SearchConnectionScenario>([
  {
    scenario: "a progressing stream",
    chunks: [
      [20_000, ":"],
      [60_000, " keepalive\n\n: second\n\n"],
      [80_000, reasoning],
      [165_000, done],
    ],
    deltaTimes: [80_000, 165_000],
    heartbeatCount: 2,
  },
  {
    scenario: "heartbeats before the first delta",
    chunks: [
      [30_000, heartbeat],
      [60_000, heartbeat],
      [85_000, heartbeat],
    ],
    heartbeatCount: 3,
    idle: { at: 90_000, reason: "no_model_progress" },
  },
  {
    scenario: "heartbeats after model deltas",
    chunks: [
      [35_000, reasoning],
      [70_000, reasoning],
      [100_000, heartbeat],
      [150_000, heartbeat],
    ],
    deltaTimes: [35_000, 70_000],
    heartbeatCount: 2,
    idle: { at: 160_000, reason: "no_model_progress" },
  },
  {
    scenario: "socket silence",
    chunks: [],
    heartbeatCount: 0,
    progressOverride: 200_000,
    idle: { at: 120_000, reason: "socket_silence" },
  },
  {
    scenario: "the configured progress interval",
    chunks: [[100_000, heartbeat]],
    heartbeatCount: 1,
    progressOverride: 150_000,
    idle: { at: 150_000, reason: "no_model_progress" },
  },
  {
    scenario: "Stop",
    chunks: [[100, heartbeat]],
    heartbeatCount: 1,
    stop: true,
  },
])(
  "Search transport records $scenario",
  async ({
    chunks,
    deltaTimes,
    heartbeatCount,
    idle,
    progressOverride,
    stop,
  }) => {
    vi.useFakeTimers();
    const dir = mkdtempSync(
      path.join(os.tmpdir(), "nestor-search-connection-"),
    );
    vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
    const controller = new AbortController();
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
      NESTOR_AI_SEARCH_MODEL_PROGRESS_IDLE_TIMEOUT_MS:
        progressOverride?.toString(),
    });
    try {
      const pending = runAgentLoop({
        messages: [{ role: "user", content: "SYNTHETIC_SEARCH_PROMPT" }],
        model: {
          chatWithTools: (messages, tools, options) =>
            client.chatWithTools!(messages, tools, {
              ...options,
              reasoningTask: "search",
            }),
        },
        tools: [],
        subjectLabel: "search",
        signal: controller.signal,
        staleToolResultChars: null,
        supersededContentOnReconnect: () => [],
        onReplyWithoutTool: (reason) =>
          Promise.resolve({
            kind: "finish",
            finish: { reason, stuck: false, needsPerson: false, data: {} },
          }),
      });
      await vi.advanceTimersByTimeAsync(0);
      const startedAt = Date.now();
      let elapsed = 0;
      for (const [at, chunk] of chunks) {
        await vi.advanceTimersByTimeAsync(at - elapsed);
        stream.enqueue(encoder.encode(chunk));
        elapsed = at;
      }
      if (idle) {
        await vi.advanceTimersByTimeAsync(idle.at - elapsed - 1);
        expect(fetch).toHaveBeenCalledOnce();
        expect(cancelled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      }
      if (stop) controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect((await pending).ending).toBe(stop ? "aborted" : "finished");
      expect(fetch).toHaveBeenCalledTimes(idle ? 2 : 1);
      expect(cancelled).toHaveBeenCalledOnce();

      const events = readdirSync(dir)
        .flatMap((file) =>
          readFileSync(path.join(dir, file), "utf8").trim().split("\n"),
        )
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const connections = events.filter(
        (event) => event.event === "provider_connection",
      );
      expect(connections[0]).toMatchObject({
        headersReceivedAtMs: startedAt,
        firstByteAtMs: chunks.length ? startedAt + chunks[0]![0] : null,
        lastByteAtMs: chunks.length ? startedAt + chunks.at(-1)![0] : null,
        firstModelDeltaAtMs: deltaTimes ? startedAt + deltaTimes[0] : null,
        lastModelDeltaAtMs: deltaTimes ? startedAt + deltaTimes[1] : null,
        maxInterDeltaMs: deltaTimes ? deltaTimes[1] - deltaTimes[0] : null,
        socketIdleMs: 120_000,
        modelProgressIdleMs: progressOverride ?? 90_000,
        heartbeatCount,
        abortOrigin: idle ? "transport_idle" : stop ? "caller_stop" : null,
        idleReason: idle?.reason ?? null,
      });
      const reconnects = events.filter(
        (event) => event.event === "model_turn_reconnect",
      );
      if (idle) {
        expect(reconnects).toEqual([
          expect.objectContaining({
            abortOrigin: "transport_idle",
            idleReason: idle.reason,
          }),
        ]);
        expect(connections[1]).toMatchObject({ abortOrigin: null });
      } else {
        expect(reconnects).toEqual([]);
      }
      expect(JSON.stringify([...connections, ...reconnects])).not.toMatch(
        /SYNTHETIC_|Done/,
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("transport propagates the original fetch AbortError unchanged", async () => {
  const abort = new DOMException("Request cancelled", "AbortError");
  await expect(
    performModelRequest({
      url: "https://provider.invalid/v1/chat/completions",
      apiMode: "chat_completions",
      headers: {},
      body: { model: "fixture", messages: [] },
      fetchImpl: () => fetch("data:,", { signal: AbortSignal.abort(abort) }),
    }),
  ).rejects.toBe(abort);
});

test("vision providers do not advertise a total deadline for a working connection", async () => {
  const { createResumeVisionProviderFromEnvironment } =
    await import("../resume-image-import/resume-image-provider-routes");
  const { createBrowserVisualAnalysisProviderFromEnvironment } =
    await import("../browser-observations/browser-observation-provider");
  const env = {
    NESTOR_AI_API_KEY: "synthetic",
    NESTOR_BROWSER_VISION_TIMEOUT_MS: "2000",
    NESTOR_RESUME_VISION_TIMEOUT_MS: "2000",
    NESTOR_AI_IDLE_TIMEOUT_MS: "5000",
  };
  for (const provider of [
    createResumeVisionProviderFromEnvironment(env),
    createBrowserVisualAnalysisProviderFromEnvironment(env),
  ]) {
    expect(provider.getStatus()).toMatchObject({
      ready: true,
      requestTimeoutMs: null,
    });
  }
});
