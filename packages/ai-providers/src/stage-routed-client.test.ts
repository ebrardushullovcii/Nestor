import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelRequestUsage } from "@nestor/contracts";
import { performModelRequest } from "./model-request-transport";
import {
  registerModelUsageSink,
  withModelUsageContext,
  type ModelUsageContext,
} from "./model-usage-scope";
import {
  createDynamicStageRoutedJobFinderAiClient,
  testAiProviderConnection,
  type StageRoutedClientResolution,
} from "./stage-routed-client";

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("model usage sink and attribution context", () => {
  it("emits request usage with reasoningEffort, providerReportedCostUsd, and inherited context, and never fails when a sink throws", async () => {
    const received: Array<{
      event: ModelRequestUsage;
      context: ModelUsageContext;
    }> = [];
    const detachThrowing = registerModelUsageSink(() => {
      throw new Error("simulated sqlite write failure");
    });
    const detachGood = registerModelUsageSink((event, context) => {
      received.push({ event, context });
    });

    try {
      const response = await withModelUsageContext(
        { searchId: "search-99", siteId: 14 },
        () =>
          withModelUsageContext({ jobId: 501 }, () =>
            performModelRequest({
              url: "https://opencode.ai/zen/go/v1/chat/completions",
              headers: {},
              body: {
                model: "deepseek-v4.1-flash",
                reasoning_effort: "low",
                messages: [{ role: "user", content: "hi" }],
              },
              apiMode: "chat_completions",
              purpose: "listing_screen",
              totalTimeoutMs: 2_000,
              retryBaseDelayMs: 0,
              retryMaxDelayMs: 0,
              fetchImpl: () =>
                Promise.resolve(
                  new Response(
                    JSON.stringify({
                      choices: [{ message: { content: "{}" } }],
                      usage: {
                        prompt_tokens: 1_200,
                        completion_tokens: 300,
                        prompt_tokens_details: { cached_tokens: 800 },
                        completion_tokens_details: { reasoning_tokens: 200 },
                        opencode: {
                          billing_source: "go",
                          list_cost: 0.00042,
                        },
                      },
                    }),
                    { headers: { "content-type": "application/json" } },
                  ),
                ),
            }),
          ),
      );
      expect(response).toBeTruthy();
      expect(received).toHaveLength(1);
      expect(received[0]!.event).toMatchObject({
        purpose: "listing_screen",
        model: "deepseek-v4.1-flash",
        reasoningEffort: "low",
        inputTokens: 1_200,
        cachedInputTokens: 800,
        outputTokens: 300,
        reasoningTokens: 200,
        providerReportedCostUsd: 0.00042,
        outcome: "completed",
      });
      expect(received[0]!.context).toEqual({
        searchId: "search-99",
        siteId: 14,
        jobId: 501,
      });
    } finally {
      detachThrowing();
      detachGood();
    }
  });
});

describe("dynamic stage-routed AI client", () => {
  it("routes discovery and apply calls to different configured providers and updates live when fingerprint changes", async () => {
    const requestedUrls: Array<{
      url: string;
      model: string;
      effort?: string | undefined;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const bodyText = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyText) as {
          model?: string;
          reasoning_effort?: string;
          reasoning?: { effort?: string };
        };
        requestedUrls.push({
          url,
          model: body.model ?? "",
          effort: body.reasoning_effort ?? body.reasoning?.effort,
        });
        if (url.endsWith("/responses")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                status: "completed",
                output: [
                  {
                    type: "message",
                    content: [{ type: "output_text", text: "ok" }],
                  },
                ],
                usage: { input_tokens: 10, output_tokens: 5 },
              }),
              { headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content: "ok" } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { headers: { "content-type": "application/json" } },
          ),
        );
      }),
    );

    let config: StageRoutedClientResolution = {
      fingerprint: "v1",
      useLegacyEnvClient: false,
      baseEnv: { NESTOR_AI_STREAMING: "0" },
      primary: {
        apiKey: "key-primary",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "chat_completions",
        model: "deepseek-v4.1-flash",
        reasoningEffort: "low",
      },
      stages: {
        apply: {
          apiKey: "key-openai",
          baseUrl: "https://api.openai.com/v1",
          apiMode: "responses",
          model: "gpt-6.2-sol",
          reasoningEffort: "high",
          overrideTaskEfforts: true,
        },
      },
    };

    const client = createDynamicStageRoutedJobFinderAiClient(() => config);
    expect(client.getStatus().model).toBe("deepseek-v4.1-flash");
    expect(client.getStatus("apply").model).toBe("gpt-6.2-sol");
    expect(client.getStatus("writing").model).toBe("deepseek-v4.1-flash");

    await client.chatWithTools!([{ role: "user", content: "scan" }], [], {
      reasoningTask: "search",
    });
    await client.chatWithTools!([{ role: "user", content: "fill" }], [], {
      reasoningTask: "apply",
    });

    expect(requestedUrls[0]).toEqual({
      url: "https://opencode.ai/zen/go/v1/chat/completions",
      model: "deepseek-v4.1-flash",
      effort: "low",
    });
    expect(requestedUrls[1]).toEqual({
      url: "https://api.openai.com/v1/responses",
      model: "gpt-6.2-sol",
      effort: "high",
    });

    // Live switch without reconstructing the client.
    config = {
      ...config,
      fingerprint: "v2",
      primary: {
        ...config.primary,
        model: "deepseek-chat",
        baseUrl: "https://api.deepseek.com/v1",
      },
    };
    expect(client.getStatus().model).toBe("deepseek-chat");
  });
});

describe("testAiProviderConnection", () => {
  it("reports missing key, healthy connection, and credit/auth refusals without leaking the key", async () => {
    const secret = "sk-super-secret-test-key-9999";

    const missing = await testAiProviderConnection({
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      apiMode: "responses",
      model: "gpt-6.2-sol",
    });
    expect(missing).toMatchObject({ ok: false, kind: "missing_key" });

    const ok = await testAiProviderConnection({
      apiKey: secret,
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "chat_completions",
      model: "deepseek-v4.1-flash",
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ choices: [{ message: { content: "ok" } }] }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    expect(ok).toMatchObject({
      ok: true,
      kind: "ok",
      model: "deepseek-v4.1-flash",
    });
    expect(JSON.stringify(ok)).not.toContain(secret);

    const quota = await testAiProviderConnection({
      apiKey: secret,
      baseUrl: "https://api.openai.com/v1",
      apiMode: "responses",
      model: "gpt-6.2-sol",
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: "insufficient_quota",
                message: "You exceeded your current quota.",
              },
            }),
            { status: 429, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    expect(quota).toMatchObject({ ok: false, kind: "funding" });
    expect(JSON.stringify(quota)).not.toContain(secret);

    // Provider echoing the rejected key in 401 body must never expose the raw secret.
    const echoedAuth = await testAiProviderConnection({
      apiKey: secret,
      baseUrl: "https://api.openai.com/v1",
      apiMode: "responses",
      model: "gpt-6.2-sol",
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: "invalid_api_key",
                message: `Incorrect API key provided: ${secret}.`,
              },
            }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    expect(echoedAuth).toMatchObject({ ok: false, kind: "authentication" });
    expect(JSON.stringify(echoedAuth)).not.toContain(secret);

    // HTTP 200 HTML page or JSON error body must NOT report false success.
    const html200 = await testAiProviderConnection({
      apiKey: secret,
      baseUrl: "https://example.com/v1",
      apiMode: "chat_completions",
      model: "deepseek-chat",
      fetchImpl: () =>
        Promise.resolve(
          new Response("<html><body>Welcome</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
        ),
    });
    expect(html200).toMatchObject({ ok: false, kind: "invalid_request" });

    const embeddedError200 = await testAiProviderConnection({
      apiKey: secret,
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "chat_completions",
      model: "deepseek-v4.1-flash",
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: "insufficient_quota",
                message: "Insufficient balance for this request.",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    expect(embeddedError200).toMatchObject({ ok: false, kind: "funding" });

    // HTTP 404 retired model returns httpStatus: 404 and clear paid-switch guidance.
    const retired404 = await testAiProviderConnection({
      apiKey: secret,
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "responses",
      model: "muse-ember-1.1-free",
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                type: "not_found_error",
                message: "Model muse-ember-1.1-free not found",
              },
            }),
            { status: 404, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    expect(retired404).toMatchObject({
      ok: false,
      kind: "invalid_request",
      httpStatus: 404,
    });
    expect(retired404.message).toContain("muse-ember-1.1");
    expect(retired404.message).toContain("deepseek-v4.1-flash");

    for (const message of ["Upstream request failed: Model is unavailable.", "Invalid response format."]) {
      const result = await testAiProviderConnection({
        apiKey: secret,
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "responses",
        model: "muse-ember-1.1",
        fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ error: { message } }), {
          status: 400, headers: { "content-type": "application/json" },
        })),
      });
      expect(result).toMatchObject({ ok: false, kind: "invalid_request", httpStatus: 400 });
      expect(result.message.includes("deepseek-v4.1-flash")).toBe(message.includes("unavailable"));
    }

    // Provider-reported allowance (OpenCode) and rate-limit headers (Meta Model API) surface cleanly.
    const withOpenCodeQuota = await testAiProviderConnection({
      apiKey: secret,
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "chat_completions",
      model: "deepseek-v4.1-flash",
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content: "ok" } }],
              usage: {
                prompt_tokens: 12,
                completion_tokens: 2,
                opencode: {
                  billing_source: "go",
                  allowance: 0.0018,
                  remaining_allowance: 14.25,
                  allowance_limit: 20,
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });
    expect(withOpenCodeQuota).toMatchObject({
      ok: true,
      kind: "ok",
      providerQuota: {
        billingSource: "go",
        remainingUsd: 14.25,
        limitUsd: 20,
        requestAllowanceUsd: 0.0018,
      },
    });
    expect(withOpenCodeQuota.message).toContain("$14.25 remaining of $20.00");

    const withMetaHeaders = await testAiProviderConnection({
      apiKey: secret,
      baseUrl: "https://api.meta.ai/v1",
      apiMode: "responses",
      model: "muse-ember-1.1",
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              object: "response",
              output_text: "ok",
              usage: { input_tokens: 10, output_tokens: 2 },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "x-ratelimit-remaining-requests": "149",
                "x-ratelimit-limit-requests": "150",
                "x-ratelimit-remaining-tokens": "2999000",
                "x-ratelimit-limit-tokens": "3000000",
              },
            },
          ),
        ),
    });
    expect(withMetaHeaders).toMatchObject({
      ok: true,
      kind: "ok",
      providerQuota: {
        rateLimitRemainingRequests: 149,
        rateLimitLimitRequests: 150,
        rateLimitRemainingTokens: 2_999_000,
        rateLimitLimitTokens: 3_000_000,
      },
    });
  });

  it("distinguishes OpenCode Zen from OpenCode Go in usage events for accurate fallback pricing", async () => {
    const received: ModelRequestUsage[] = [];
    const detach = registerModelUsageSink((event) => {
      received.push(event);
    });
    try {
      await performModelRequest({
        url: "https://opencode.ai/zen/v1/chat/completions",
        headers: {},
        body: {
          model: "deepseek-v4.1-flash",
          messages: [{ role: "user", content: "hi" }],
        },
        apiMode: "chat_completions",
        purpose: "search",
        totalTimeoutMs: 2_000,
        retryBaseDelayMs: 0,
        retryMaxDelayMs: 0,
        fetchImpl: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                choices: [{ message: { content: "{}" } }],
                usage: { prompt_tokens: 1_000, completion_tokens: 200 },
              }),
              { headers: { "content-type": "application/json" } },
            ),
          ),
      });
      expect(received).toHaveLength(1);
      expect(received[0]!.provider).toBe("https://opencode.ai/zen");
    } finally {
      detach();
    }
  });
});
