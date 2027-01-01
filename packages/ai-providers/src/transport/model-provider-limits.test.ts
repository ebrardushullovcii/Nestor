import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  aiAccessBlocks,
  aiAccessStatus,
  getAiProviderAccessFailure,
  isAiProviderRateLimited,
  isAiServiceBusy,
  resetAiAccessForTests,
} from "../provider-routing/ai-provider-access-failure";
import { performModelRequest } from "./model-request-transport";
import { withModelProviderProgress } from "../model-requests/model-request-events";
import { runAgentLoop, runModelTurn } from "@nestor/agent-runtime";
import { createOpenAiCompatibleJobFinderAiClient } from "../openai-compatible";

beforeEach(() => {
  resetAiAccessForTests();
  vi.useFakeTimers();
});
afterEach(() => {
  resetAiAccessForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const complete = () =>
  json({
    choices: [{ message: { content: "Complete" }, finish_reason: "stop" }],
  });
const input = {
  url: "https://model.example/v1/chat/completions",
  headers: { Authorization: "Bearer synthetic" },
  body: { model: "synthetic", messages: [] },
  apiMode: "chat_completions" as const,
  retryBaseDelayMs: 1,
};

test("a gateway Input too long 400 is recovered with exact readable parts by the agent runtime", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: unknown, init?: RequestInit) => {
      if (typeof init?.body !== "string")
        throw Error("Expected a JSON request body");
      requests.push(init.body);
      return Promise.resolve(
        requests.length === 1
          ? json(
              {
                error: {
                  type: "invalid_request_error",
                  message:
                    "Upstream request failed: [invalid_request_error] Input too long: model limit 1048576 tokens, requested 1603421 tokens.",
                },
              },
              400,
            )
          : json({
              choices: [
                {
                  message: {
                    tool_calls: [
                      {
                        id: "finish-once",
                        type: "function",
                        function: { name: "finish", arguments: "{}" },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
            }),
      );
    }),
  );
  const client = createOpenAiCompatibleJobFinderAiClient({
    baseUrl: "https://model.example/v1",
    model: "synthetic",
    apiKey: "synthetic",
  });
  const execute = vi.fn(() =>
    Promise.resolve({
      kind: "finish" as const,
      finish: {
        reason: "Complete",
        stuck: false,
        needsPerson: false,
        data: {},
      },
    }),
  );
  const text =
    "Visible synthetic page fact. ".repeat(3000) + "Last visible fact.";
  const result = await runAgentLoop({
    model: { chatWithTools: client.chatWithTools.bind(client) },
    messages: [{ role: "user", content: text }],
    subjectLabel: "synthetic page",
    compactionMaxChars: 1_000_000,
    tools: [
      {
        definition: {
          type: "function",
          function: {
            name: "finish",
            description: "Finish",
            parameters: { type: "object", properties: {} },
          },
        },
        execute,
      },
    ],
  });
  expect(result.ending).toBe("finished");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toContain("Last visible fact.");
  expect(requests[1]).toContain("Exact content in ordered parts");
  expect(requests[1]).toContain("read_context_part");
  expect(requests[1]!.length).toBeLessThan(requests[0]!.length);
  expect(execute).toHaveBeenCalledOnce();
});

test("ten consecutive 429s respect Retry-After and finish on the eleventh call", async () => {
  const moments: number[] = [];
  const fetchImpl = vi.fn(async () => {
    moments.push(Date.now());
    return Promise.resolve(
      moments.length <= 10
        ? json({ error: { message: "Slow down" } }, 429, {
            "Retry-After": "30",
          })
        : complete(),
    );
  });
  const progress = vi.fn();
  const pending = withModelProviderProgress(progress, () =>
    performModelRequest({ ...input, fetchImpl }),
  );
  await vi.advanceTimersByTimeAsync(299_999);
  expect(fetchImpl).toHaveBeenCalledTimes(10);
  await vi.advanceTimersByTimeAsync(1);
  expect((await pending).choices?.[0]?.message?.content).toBe("Complete");
  expect(moments.slice(1).map((at, i) => at - moments[i]!)).toEqual(
    Array(10).fill(30_000),
  );
  expect(progress.mock.calls.at(-1)).toEqual([false]);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([200, 429, 503])(
  "%i capacity error waits the body's full 30 seconds",
  async (status) => {
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(() =>
        json(
          {
            error: {
              message:
                "Upstream request failed: [prefill_cap_refused] the cell is at capacity; retry shortly (after 30 s)",
            },
          },
          status,
        ),
      )
      .mockImplementation(complete);
    const pending = performModelRequest({ ...input, fetchImpl });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchImpl).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).choices?.[0]?.message?.content).toBe("Complete");
  },
);

test("Retry-After takes precedence over a different body advice and the exponential cap", async () => {
  const fetchImpl = vi
    .fn()
    .mockImplementationOnce(() =>
      json(
        { error: { message: "at capacity; retry shortly (after 30 s)" } },
        429,
        { "Retry-After": "240" },
      ),
    )
    .mockImplementation(complete);
  // The enclosing turn must not mistake this intentional wait for 180s silence.
  const pending = runModelTurn(
    (options) => performModelRequest({ ...input, ...options, fetchImpl }),
    {},
  );
  await vi.advanceTimersByTimeAsync(239_999);
  expect(fetchImpl).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect((await pending).choices?.[0]?.message?.content).toBe("Complete");
});

test("a request quota that resets shortly is a provider wait; insufficient account quota is permanent", async () => {
  const fetchImpl = vi
    .fn()
    .mockImplementationOnce(() =>
      json(
        {
          error: { message: "Quota exceeded: rate limit; retry in 30 seconds" },
        },
        429,
      ),
    )
    .mockImplementation(complete);
  const pending = performModelRequest({ ...input, fetchImpl });
  await vi.advanceTimersByTimeAsync(30_000);
  expect((await pending).choices?.[0]?.message?.content).toBe("Complete");
  const rejected = vi.fn(() =>
    Promise.resolve(
      json(
        {
          error: {
            code: "insufficient_quota",
            message:
              "You exceeded your current quota, check your plan and billing details.",
          },
        },
        429,
      ),
    ),
  );
  await expect(
    performModelRequest({ ...input, fetchImpl: rejected }),
  ).rejects.toThrow("check your plan and billing details");
  expect(rejected).toHaveBeenCalledOnce();
});

test("a silent stream reconnects more than once and then completes", async () => {
  const cancelled = vi.fn();
  let calls = 0;
  const fetchImpl = vi.fn(() =>
    Promise.resolve(
      ++calls <= 3
        ? new Response(new ReadableStream({ cancel: cancelled }), {
            headers: { "content-type": "text/event-stream" },
          })
        : complete(),
    ),
  );
  const pending = performModelRequest({
    ...input,
    idleTimeoutMs: 50,
    retryBaseDelayMs: 0,
    fetchImpl,
  });
  await vi.advanceTimersByTimeAsync(150);
  expect((await pending).choices?.[0]?.message?.content).toBe("Complete");
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  expect(cancelled).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

test("Stop cancels a provider wait immediately and clears its progress", async () => {
  const controller = new AbortController();
  const fetchImpl = vi.fn(() =>
    Promise.resolve(
      json({ error: "slow down" }, 429, { "Retry-After": "300" }),
    ),
  );
  const progress = vi.fn();
  const pending = withModelProviderProgress(progress, () =>
    performModelRequest({ ...input, fetchImpl, signal: controller.signal }),
  );
  const stopped = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(0);
  expect(progress).toHaveBeenLastCalledWith(true);
  controller.abort();
  await stopped;
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenLastCalledWith(false);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  [401, "API key rejected"],
  [400, "invalid parameter"],
  [429, "insufficient_quota: your plan is used up"],
  [200, "Your quota is exhausted; try again next month"],
] as const)(
  "%i permanent account/request error fails immediately: %s",
  async (status, message) => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(json({ error: { message } }, status)),
    );
    await expect(performModelRequest({ ...input, fetchImpl })).rejects.toThrow(
      message,
    );
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("concurrent and newly arriving calls share an extended route cooldown; other routes proceed", async () => {
  let second!: (response: Response) => void;
  const times: number[] = [];
  const fetchImpl = vi.fn(async () => {
    times.push(Date.now());
    if (times.length === 1)
      return Promise.resolve(
        json({ error: "slow down" }, 429, { "Retry-After": "30" }),
      );
    if (times.length === 2)
      return new Promise<Response>((resolve) => {
        second = resolve;
      });
    return Promise.resolve(complete());
  });
  const start = Date.now();
  const a = performModelRequest({ ...input, fetchImpl });
  const b = performModelRequest({ ...input, fetchImpl });
  await vi.advanceTimersByTimeAsync(1000);
  const c = performModelRequest({ ...input, fetchImpl });
  const other = performModelRequest({
    ...input,
    body: { model: "other" },
    fetchImpl,
  });
  await other;
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  second(json({ error: "slow down" }, 429, { "Retry-After": "30" }));
  await vi.advanceTimersByTimeAsync(29_999);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([a, b, c]);
  expect(times.slice(3)).toEqual([
    start + 31_000,
    start + 31_000,
    start + 31_000,
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

test("an OpenCode concurrency refusal paces later attempts across gateway paths", async () => {
  let inFlight = 0;
  let refused = 0;
  let peakAfterCooldown = 0;
  const opening = Date.now();
  const fetchImpl = vi.fn(async () => {
    if (inFlight === 3) {
      refused++;
      return json(
        {
          error: {
            message:
              "Your workspace has reached the concurrency limit for this model (current limit: 3). Please send fewer requests in parallel and retry when a slot is available.",
          },
        },
        429,
        { "Retry-After": "0.02" },
      );
    }
    inFlight++;
    if (Date.now() > opening)
      peakAfterCooldown = Math.max(peakAfterCooldown, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 8));
    inFlight--;
    return complete();
  });
  const requests = Array.from({ length: 12 }, (_, index) =>
    performModelRequest({
      ...input,
      url:
        index % 2
          ? "https://opencode.ai/zen/go/v1/chat/completions"
          : "https://opencode.ai/inference/go/openai/v1/chat/completions",
      fetchImpl,
    }),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  await Promise.all(requests);
  expect(refused).toBe(9);
  expect(fetchImpl).toHaveBeenCalledTimes(21);
  expect(peakAfterCooldown).toBe(3);
  expect(vi.getTimerCount()).toBe(0);
});

test("Stop cancels a call waiting for a provider slot before it is sent", async () => {
  let finish!: (response: Response) => void;
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(
      json({ error: "slow down" }, 429, { "Retry-After": "0" }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementation(complete);
  const active = performModelRequest({ ...input, fetchImpl });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchImpl).toHaveBeenCalledTimes(2);

  const controller = new AbortController();
  const waiting = performModelRequest({
    ...input,
    fetchImpl,
    signal: controller.signal,
  });
  const stopped = expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await stopped;
  finish(complete());
  await active;
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

test("an apply model turn stays running through ten 429s and finishes once, without replaying a tool", async () => {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        ++calls <= 10
          ? json({ error: "slow down" }, 429, { "Retry-After": "30" })
          : json({
              choices: [
                {
                  message: {
                    tool_calls: [
                      {
                        id: "finish-once",
                        type: "function",
                        function: { name: "finish", arguments: "{}" },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
            }),
      ),
    ),
  );
  const client = createOpenAiCompatibleJobFinderAiClient({
    baseUrl: "https://model.example/v1",
    model: "synthetic",
    apiKey: "synthetic",
  });
  const execute = vi.fn(async () =>
    Promise.resolve({
      kind: "finish" as const,
      finish: {
        reason: "Complete",
        stuck: false,
        needsPerson: false,
        data: {},
      },
    }),
  );
  const notes: string[] = [];
  let finished = false;
  const pending = runAgentLoop({
    model: { chatWithTools: client.chatWithTools.bind(client) },
    messages: [],
    tools: [
      {
        definition: {
          type: "function",
          function: {
            name: "finish",
            description: "Finish",
            parameters: { type: "object", properties: {} },
          },
        },
        execute,
      },
    ],
    subjectLabel: "the application",
    onStep: ({ note }) => {
      notes.push(note);
    },
  }).then((value) => {
    finished = true;
    return value;
  });
  await vi.advanceTimersByTimeAsync(299_999);
  expect(finished).toBe(false);
  expect(notes).toContain("waiting for the AI provider");
  expect(execute).not.toHaveBeenCalled();
  // A sustained outage can extend the delay beyond the server's minimum.
  await vi.runAllTimersAsync();
  expect(calls).toBe(11);
  expect((await pending).ending).toBe("finished");
  expect(execute).toHaveBeenCalledOnce();
});

test("429 GoUsageLimitError / multi-day Retry-After fails fast as ai_account funding refusal with sanitized diagnostics", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const upgradeUrl = "https://model.example.test/console/wrk_synthetic/go";
  const bodyMessage = `Plan usage limit reached (weekly, resets in 4d 21h). To keep going now, turn on Extra Usage or upgrade to Go Plus at ${upgradeUrl}?token=secret123.`;
  const fetchImpl = vi.fn(() =>
    Promise.resolve(
      json(
        {
          error: {
            type: "GoUsageLimitError",
            limitName: "weekly",
            message: bodyMessage,
          },
        },
        429,
        { "Retry-After": "423090" },
      ),
    ),
  );
  const failure = await performModelRequest({
    ...input,
    headers: { Authorization: "Bearer sk-synthetic-secret-key-99999" },
    purpose: "search",
    fetchImpl,
  }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(Error);
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  const accessFailure = getAiProviderAccessFailure(failure);
  expect(accessFailure).toMatchObject({
    reason: "funding",
    owner: "person",
    actionUrl: `${upgradeUrl}?token=secret123`,
  });
  expect(accessFailure?.providerMessage).toContain("4d 21h");
  expect(aiAccessStatus()).toBe("blocked");

  const diagCall = warn.mock.calls.find(([tag]) => tag === "[AI http 429]");
  expect(diagCall).toBeTruthy();
  const diagJson = String(diagCall?.[1] ?? "");
  expect(diagJson).not.toContain("sk-synthetic-secret-key-99999");
  expect(diagJson).not.toContain("token=secret123");
  expect(JSON.parse(diagJson)).toMatchObject({
    httpStatus: 429,
    errorCode: "GoUsageLimitError",
    retryAfterMs: 423_090_000,
    retryAfterFormatted: "4d 21h",
    disposition: "ai_account_refusal",
  });
  warn.mockRestore();
});

test("generic 429 with long Retry-After (>= 30m) fails fast as ai_account pause while short 429 (5s, 60s) retries cleanly", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  // Short 429 retries cleanly
  const shortFetch = vi
    .fn()
    .mockImplementationOnce(() =>
      json({ error: { message: "Too many requests" } }, 429, {
        "Retry-After": "5",
      }),
    )
    .mockImplementationOnce(() =>
      json({ error: { message: "Too many requests" } }, 429, {
        "Retry-After": "60",
      }),
    )
    .mockImplementation(complete);
  const shortPending = performModelRequest({ ...input, fetchImpl: shortFetch });
  await vi.advanceTimersByTimeAsync(5_000);
  await vi.advanceTimersByTimeAsync(60_000);
  expect((await shortPending).choices?.[0]?.message?.content).toBe("Complete");
  expect(shortFetch).toHaveBeenCalledTimes(3);
  expect(aiAccessBlocks()).toEqual([]);

  // Long Retry-After (423090s = 4d 21h) fails fast with formatted reset window
  const longFetch = vi.fn(() =>
    Promise.resolve(
      json({ error: { message: "Weekly usage limit reached" } }, 429, {
        "Retry-After": "423090",
      }),
    ),
  );
  const longErr = await performModelRequest({
    ...input,
    headers: { Authorization: "Bearer key-long-window" },
    fetchImpl: longFetch,
  }).catch((error: unknown) => error);
  expect(longFetch).toHaveBeenCalledOnce();
  expect(getAiProviderAccessFailure(longErr)).toMatchObject({
    reason: "funding",
    providerMessage: "Weekly usage limit reached — resets in 4d 21h.",
  });
  expect(isAiServiceBusy(longErr)).toBe(false);
  expect(isAiProviderRateLimited(longErr)).toBe(false);

  // Subsequent call on the same refused credentials hits cached rejection without calling provider again
  const cachedErr = await performModelRequest({
    ...input,
    headers: { Authorization: "Bearer key-long-window" },
    fetchImpl: longFetch,
  }).catch((error: unknown) => error);
  expect(longFetch).toHaveBeenCalledOnce();
  expect(getAiProviderAccessFailure(cachedErr)).toMatchObject({
    reason: "funding",
    providerMessage: "Weekly usage limit reached — resets in 4d 21h.",
  });
  warn.mockRestore();
});

test("code-only GoUsageLimitError fails fast, short per-minute usage limit retries cleanly, and 429 diagnostics redact opaque headers/cookies", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

  // 1. Code-only GoUsageLimitError (no error.message) fails fast as ai_account funding refusal.
  const codeOnlyFetch = vi.fn(() =>
    Promise.resolve(
      json({ error: { code: "GoUsageLimitError" } }, 429, {
        "Retry-After": "120",
      }),
    ),
  );
  const codeOnlyErr = await performModelRequest({
    ...input,
    headers: { Authorization: "Bearer key-code-only" },
    fetchImpl: codeOnlyFetch,
  }).catch((error: unknown) => error);
  expect(codeOnlyFetch).toHaveBeenCalledOnce();
  expect(getAiProviderAccessFailure(codeOnlyErr)).toMatchObject({
    reason: "funding",
    owner: "person",
  });
  resetAiAccessForTests();

  // 2. Short-window per-minute token usage limit with Retry-After: 10 stays transient and retries cleanly.
  const rpmFetch = vi
    .fn()
    .mockImplementationOnce(() =>
      json(
        {
          error: {
            message:
              "Per-minute token usage limit exceeded (x-api-key: opaque_secret_123, Cookie: sid=abc; csrf=xyz).",
            code: "sk-leaked-secret-code-12345",
          },
        },
        429,
        { "Retry-After": "10" },
      ),
    )
    .mockImplementation(complete);
  const rpmPending = performModelRequest({
    ...input,
    headers: { Authorization: "Bearer key-rpm-test" },
    fetchImpl: rpmFetch,
  });
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await rpmPending).choices?.[0]?.message?.content).toBe("Complete");
  expect(rpmFetch).toHaveBeenCalledTimes(2);
  expect(aiAccessBlocks()).toEqual([]);

  // 3. Diagnostic log scrubbed opaque x-api-key, Cookie values, and secret-like errorCode.
  const rpmDiagCall = warn.mock.calls.find(
    ([tag, payload]) =>
      tag === "[AI http 429]" &&
      String(payload ?? "").includes("retry_scheduled"),
  );
  expect(rpmDiagCall).toBeTruthy();
  const rpmDiagJson = String(rpmDiagCall?.[1] ?? "");
  expect(rpmDiagJson).not.toContain("opaque_secret_123");
  expect(rpmDiagJson).not.toContain("sid=abc");
  expect(rpmDiagJson).not.toContain("csrf=xyz");
  expect(rpmDiagJson).not.toContain("sk-leaked-secret-code-12345");
  expect(JSON.parse(rpmDiagJson)).not.toHaveProperty("errorCode");
  warn.mockRestore();
});

test("repeated Retry-After: 0 and past HTTP-date Retry-After fall back to exponential backoff after the first retry", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    let failing = true;
    const timestamps: number[] = [];
    const start = Date.now();
    const fetchImpl = vi.fn(() => {
      timestamps.push(Date.now() - start);
      if (failing && timestamps.length < 20) {
        return Promise.resolve(
          json({ error: { message: "overloaded" } }, 503, {
            "Retry-After":
              timestamps.length % 2 === 1
                ? "0"
                : "Thu, 01 Jan 1970 00:00:00 GMT",
          }),
        );
      }
      return Promise.resolve(complete());
    });
    const pending = performModelRequest({
      ...input,
      retryBaseDelayMs: 1_000,
      retryMaxDelayMs: 20_000,
      fetchImpl,
    });
    await vi.advanceTimersByTimeAsync(29_999);
    // Attempt 0 retries once immediately (0ms), then exponential backoff paces
    // attempts 2..4 at 2s, 6s, 14s (attempt 5 is at 30s).
    expect(timestamps).toEqual([0, 0, 2_000, 6_000, 14_000]);
    failing = false;
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).choices?.[0]?.message?.content).toBe("Complete");
    expect(timestamps).toEqual([0, 0, 2_000, 6_000, 14_000, 30_000]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});

test("concurrent callers on 429/503/network outages serialize probes and advance monotonic route backoff", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    for (const mode of ["429", "503", "network"] as const) {
      let failing = true;
      const start = Date.now();
      const failureTimes: number[] = [];
      const fetchImpl = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (failing) {
          failureTimes.push(Date.now() - start);
          if (mode === "network") throw new TypeError("fetch failed");
          return json(
            {
              error: { message: mode === "429" ? "slow down" : "unavailable" },
            },
            Number(mode),
          );
        }
        return complete();
      });
      const routeInput = {
        ...input,
        url: `https://concurrent-${mode}.example.test/v1/chat/completions`,
        retryBaseDelayMs: 1_000,
        retryMaxDelayMs: 20_000,
        fetchImpl,
      };
      const calls = [
        performModelRequest(routeInput),
        performModelRequest(routeInput),
        performModelRequest(routeInput),
      ];
      // 30s outage: 3 already-in-flight failures in wave 0, then 1 serialized
      // probe per monotonic backoff interval (1s, 2s, 4s, 8s -> 4 probes; next
      // probe is at +16s = ~31s).
      await vi.advanceTimersByTimeAsync(30_000);
      expect(failureTimes).toHaveLength(7);
      const probeGaps = failureTimes
        .slice(3)
        .map((time, index) => time - failureTimes[index + 2]!);
      expect(probeGaps[0]).toBeGreaterThanOrEqual(1_000);
      expect(probeGaps[1]).toBeGreaterThanOrEqual(2_000);
      expect(probeGaps[2]).toBeGreaterThanOrEqual(4_000);
      expect(probeGaps[3]).toBeGreaterThanOrEqual(8_000);

      failing = false;
      await vi.advanceTimersByTimeAsync(20_000);
      const results = await Promise.all(calls);
      expect(results.map((r) => r.choices?.[0]?.message?.content)).toEqual([
        "Complete",
        "Complete",
        "Complete",
      ]);
      expect(vi.getTimerCount()).toBe(0);
    }
  } finally {
    vi.restoreAllMocks();
  }
});

test("repeated small positive Retry-After backs off exponentially after attempt 0 instead of hammering every 2s", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    let failing = true;
    const timestamps: number[] = [];
    const start = Date.now();
    const fetchImpl = vi.fn(() => {
      timestamps.push(Date.now() - start);
      if (failing) {
        return Promise.resolve(
          json({ error: { message: "Slow down" } }, 429, {
            "Retry-After": "2",
          }),
        );
      }
      return Promise.resolve(complete());
    });
    const pending = performModelRequest({
      ...input,
      url: "https://small-retry-after.example.test/v1/chat/completions",
      retryBaseDelayMs: 1_000,
      fetchImpl,
    });
    // Attempt 0 honors Retry-After: 2s -> t=2s; attempt 1: max(2s, 2s)=2s -> t=4s;
    // attempt 2: max(2s, 4s)=4s -> t=8s; attempt 3: max(2s, 8s)=8s -> t=16s;
    // attempt 4: max(2s, 16s)=16s -> t=32s.
    await vi.advanceTimersByTimeAsync(31_999);
    expect(timestamps).toEqual([0, 2_000, 4_000, 8_000, 16_000]);
    failing = false;
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).choices?.[0]?.message?.content).toBe("Complete");
    expect(timestamps).toEqual([0, 2_000, 4_000, 8_000, 16_000, 32_000]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});

test("a sustained 20-minute outage across 3 concurrent callers escalates backoff to 120s without retry budgets or lost work", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    let failing = true;
    let failedCalls = 0;
    const fetchImpl = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (failing) {
        failedCalls += 1;
        return json(
          { error: { message: "Upstream temporarily unavailable" } },
          503,
        );
      }
      return complete();
    });
    const routeInput = {
      ...input,
      url: "https://sustained-outage.example.test/v1/chat/completions",
      retryBaseDelayMs: 1_000,
      fetchImpl,
    };
    const calls = [
      performModelRequest(routeInput),
      performModelRequest(routeInput),
      performModelRequest(routeInput),
    ];
    // 20 minutes of outage: 3 initial wave calls + 16 serialized probes
    // (1s, 2s, 4s, 8s, 16s, 20s, 64s, then 120s intervals) instead of ~60-211 errors.
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(failedCalls).toBeLessThanOrEqual(20);

    // Provider recovers -> all 3 queued callers complete without losing work.
    failing = false;
    await vi.advanceTimersByTimeAsync(125_000);
    const results = await Promise.all(calls);
    expect(results.map((r) => r.choices?.[0]?.message?.content)).toEqual([
      "Complete",
      "Complete",
      "Complete",
    ]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});

test("concurrent idle_timeout stalls serialize probes and advance shared route backoff", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    let stalled = true;
    let attempts = 0;
    const fetchImpl = vi.fn(() => {
      attempts += 1;
      if (stalled) {
        return Promise.resolve(
          new Response(new ReadableStream({ cancel: () => undefined }), {
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      return Promise.resolve(complete());
    });
    const routeInput = {
      ...input,
      url: "https://stalled-idle.example.test/v1/chat/completions",
      idleTimeoutMs: 1_000,
      retryBaseDelayMs: 1_000,
      fetchImpl,
    };
    const calls = [
      performModelRequest(routeInput),
      performModelRequest(routeInput),
      performModelRequest(routeInput),
    ];
    // Wave 0 has 3 in-flight stalls (t=0..1s), then 1 serialized probe per backoff interval.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempts).toBeLessThanOrEqual(6);

    stalled = false;
    await vi.advanceTimersByTimeAsync(15_000);
    const results = await Promise.all(calls);
    expect(results.map((r) => r.choices?.[0]?.message?.content)).toEqual([
      "Complete",
      "Complete",
      "Complete",
    ]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});
