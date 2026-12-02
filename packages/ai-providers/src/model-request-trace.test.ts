import { afterEach, expect, test, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgentLoop } from "@nestor/agent-runtime";
import { performModelRequest } from "./model-request-transport";
import { createOpenAiCompatibleJobFinderAiClient } from "./openai-compatible";

afterEach(() => {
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
      totalTimeoutMs: 5000,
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

test.each(["heartbeat", "silence", "stop"] as const)(
  "Search records %s through the tool-calling transport",
  async (scenario) => {
    vi.useFakeTimers();
    const dir = mkdtempSync(
      path.join(os.tmpdir(), "nestor-search-connection-"),
    );
    vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const done =
      'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    const headers = { "content-type": "text/event-stream" };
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
    const idleTimeoutMs = 300_000;
    const model = createOpenAiCompatibleJobFinderAiClient({
      baseUrl: "https://provider.invalid/v1",
      apiKey: "SYNTHETIC_TOKEN",
      model: "fixture",
      apiMode: "chat_completions",
      idleTimeoutMs,
    });
    try {
      const pending = runAgentLoop({
        messages: [{ role: "user", content: "SYNTHETIC_SEARCH_PROMPT" }],
        model,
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
      const headersAt = Date.now();
      let firstByteAt: number | null = null;
      let deltaAt: number | null = null;
      if (scenario === "heartbeat") {
        await vi.advanceTimersByTimeAsync(200_000);
        firstByteAt = Date.now();
        stream.enqueue(encoder.encode(":"));
        await vi.advanceTimersByTimeAsync(100_000);
        stream.enqueue(
          encoder.encode(" SYNTHETIC_HEARTBEAT\r\n\r\n: second\n\n"),
        );
        await vi.advanceTimersByTimeAsync(200_000);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(cancelled).not.toHaveBeenCalled();
        deltaAt = Date.now();
        stream.enqueue(encoder.encode(done));
      } else if (scenario === "stop") {
        await vi.advanceTimersByTimeAsync(100);
        controller.abort(); // stop_search aborts the active search signal.
      }
      await vi.advanceTimersByTimeAsync(idleTimeoutMs);
      expect((await pending).ending).toBe(
        scenario === "stop" ? "aborted" : "finished",
      );
      expect(fetch).toHaveBeenCalledTimes(scenario === "silence" ? 2 : 1);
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
        headersReceivedAtMs: headersAt,
        firstByteAtMs: firstByteAt,
        lastByteAtMs: deltaAt,
        firstModelDeltaAtMs: deltaAt,
        heartbeatCount: scenario === "heartbeat" ? 2 : 0,
        abortOrigin:
          scenario === "silence"
            ? "transport_idle"
            : scenario === "stop"
              ? "caller_stop"
              : null,
      });
      const reconnects = events.filter(
        (event) => event.event === "model_turn_reconnect",
      );
      if (scenario === "silence") {
        expect(reconnects).toEqual([
          expect.objectContaining({ abortOrigin: "transport_idle" }),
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
