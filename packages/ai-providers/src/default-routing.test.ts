import { afterEach, expect, test, vi } from "vitest";
import { createJobFinderAiClientFromEnvironment } from "./openai-compatible";
import { createResumeVisionProviderFromEnvironment } from "./resume-vision";
import { createBrowserVisualAnalysisProviderFromEnvironment } from "./browser-visual-analysis";
import { createLiveAssistantProvidersFromEnvironment } from "./live-assistant";
import { resolveAssistantModelCapabilities } from "./assistant-model";

afterEach(() => vi.unstubAllGlobals());

test("key-only product routes select Muse Ember 1.1 Free with high effort on every task", async () => {
  const requests: { url: string; model: string; effort: string | undefined }[] =
    [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as {
        model: string;
        reasoning?: { effort?: string };
      };
      requests.push({
        url,
        model: body.model,
        effort: body.reasoning?.effort,
      });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: "{}" }],
              },
            ],
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
      );
    }),
  );
  const env = {
    NESTOR_AI_API_KEY: "synthetic-key",
    NESTOR_AI_STREAMING: "false",
  };
  const client = createJobFinderAiClientFromEnvironment(env);
  expect(client.getStatus()).toMatchObject({
    model: "muse-ember-1.1-free",
    modelContextWindowTokens: 1_048_576,
  });
  expect(createResumeVisionProviderFromEnvironment(env).getStatus().model).toBe(
    "muse-ember-1.1-free",
  );
  expect(
    createBrowserVisualAnalysisProviderFromEnvironment(env).getStatus().model,
  ).toBe("muse-ember-1.1-free");
  const live = createLiveAssistantProvidersFromEnvironment(env);
  expect(live.cueCardProvider.getStatus().detail).toContain(
    "muse-ember-1.1-free",
  );
  expect(live.screenshotVisionProvider.getStatus().detail).toContain(
    "muse-ember-1.1-free",
  );
  expect(
    resolveAssistantModelCapabilities({ model: "muse-ember-1.1-free" }),
  ).toMatchObject({
    apiMode: "responses",
    images: true,
    continuation: "none",
    contextWindowTokens: 1_048_576,
  });
  for (const reasoningTask of [
    "fit_batch",
    "listing_screen",
    "resume_import",
    "apply",
    "claim_check",
    "listing_read",
    "page_read",
  ] as const)
    await client.chatWithTools!([], [], { reasoningTask, jsonOutput: true });
  expect(requests.map((r) => r.model)).toEqual(
    Array(7).fill("muse-ember-1.1-free"),
  );
  expect(requests.every((r) => r.url.endsWith("/responses"))).toBe(true);
  // Owner decision 2026-12-11 (ADR 0079 amendment): Ember keeps high on
  // fit_batch, listing_screen and page_read too; the low/medium task defaults
  // belong to DeepSeek only.
  expect(requests.map((r) => r.effort)).toEqual(Array(7).fill("high"));
  const override = createJobFinderAiClientFromEnvironment({
    ...env,
    NESTOR_AI_FIT_REASONING_EFFORT: "low",
  });
  await override.chatWithTools!([], [], { reasoningTask: "fit_batch" });
  expect(requests.at(-1)?.effort).toBe("low");
});

test("DeepSeek V4.1 Flash stays selectable with its benchmarked bulk task defaults", async () => {
  const efforts: (string | undefined)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init?: RequestInit) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as { reasoning_effort?: string };
      efforts.push(body.reasoning_effort);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
      );
    }),
  );
  const client = createJobFinderAiClientFromEnvironment({
    NESTOR_AI_API_KEY: "synthetic-key",
    NESTOR_AI_STREAMING: "false",
    NESTOR_AI_MODEL: "deepseek-v4.1-flash",
    NESTOR_AI_API_MODE: "chat_completions",
  });
  expect(client.getStatus()).toMatchObject({
    model: "deepseek-v4.1-flash",
    modelContextWindowTokens: 1_000_000,
  });
  for (const reasoningTask of [
    "page_read",
    "listing_screen",
    "fit_batch",
    "apply",
  ] as const)
    await client.chatWithTools!([], [], { reasoningTask, jsonOutput: true });
  expect(efforts).toEqual(["low", "low", "medium", "high"]);
});
