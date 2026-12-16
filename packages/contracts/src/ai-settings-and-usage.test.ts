import { describe, expect, it } from "vitest";
import {
  AI_ACCESS_MESSAGES,
  aiProviderAccessReasonFromMessage,
  isAiProviderAccessMessage,
} from "./ai-access";
import {
  AI_PAID_SWITCH_OPTIONS,
  AI_PROVIDER_PRESETS,
  getAiProviderPreset,
  inferAiProviderPresetFromBaseUrl,
} from "./ai-settings";
import { estimateAiUsageCostUsd } from "./ai-usage";

describe("AI provider presets and URL inference", () => {
  it("exposes verified paid presets for Meta Model API, OpenCode Zen, OpenRouter, and OpenCode Go", () => {
    const ids = AI_PROVIDER_PRESETS.map((preset) => preset.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "opencode_go",
        "meta_ai",
        "opencode_zen",
        "openrouter",
        "deepseek",
        "openai",
        "anthropic",
        "custom",
      ]),
    );

    expect(getAiProviderPreset("meta_ai")).toMatchObject({
      defaultBaseUrl: "https://api.meta.ai/v1",
      defaultApiMode: "responses",
      defaultModel: "muse-ember-1.1",
    });

    expect(getAiProviderPreset("opencode_zen")).toMatchObject({
      defaultBaseUrl: "https://opencode.ai/zen/v1",
      defaultApiMode: "chat_completions",
      defaultModel: "deepseek-v4.1-flash",
    });
    expect(
      getAiProviderPreset("opencode_zen").suggestedModels.map((m) => m.id),
    ).toEqual(
      expect.arrayContaining([
        "deepseek-v4.1-flash",
        "deepseek-v4.1-flash-fast",
        "muse-ember-1.1",
      ]),
    );

    expect(getAiProviderPreset("openrouter")).toMatchObject({
      defaultBaseUrl: "https://openrouter.ai/api/v1",
      defaultApiMode: "chat_completions",
      defaultModel: "deepseek/deepseek-v4.1-flash-1214",
    });
    expect(
      getAiProviderPreset("openrouter").suggestedModels.map((m) => m.id),
    ).toEqual(
      expect.arrayContaining([
        "deepseek/deepseek-v4.1-flash-1214",
        "meta/muse-ember-1.1",
        "deepseek/deepseek-v4.1-flash",
      ]),
    );

    expect(AI_PAID_SWITCH_OPTIONS.map((o) => o.providerId)).toEqual(
      expect.arrayContaining([
        "meta_ai",
        "opencode_zen",
        "opencode_go",
        "openrouter",
      ]),
    );
  });

  it("infers provider presets accurately from base URLs including OpenCode Go vs Zen", () => {
    expect(inferAiProviderPresetFromBaseUrl("https://api.meta.ai/v1")).toBe(
      "meta_ai",
    );
    expect(
      inferAiProviderPresetFromBaseUrl("https://openrouter.ai/api/v1"),
    ).toBe("openrouter");
    expect(
      inferAiProviderPresetFromBaseUrl("https://opencode.ai/zen/v1"),
    ).toBe("opencode_zen");
    expect(
      inferAiProviderPresetFromBaseUrl(
        "https://opencode.ai/inference/openai/v1",
      ),
    ).toBe("opencode_zen");
    expect(
      inferAiProviderPresetFromBaseUrl("https://opencode.ai/zen/go/v1"),
    ).toBe("opencode_go");
    expect(
      inferAiProviderPresetFromBaseUrl(
        "https://opencode.ai/inference/go/openai/v1",
      ),
    ).toBe("opencode_go");
    expect(inferAiProviderPresetFromBaseUrl("https://opencode.ai")).toBe(
      "opencode_go",
    );
  });
});

describe("estimateAiUsageCostUsd", () => {
  it("calculates exact USD costs for paid Muse Ember 1.1, DeepSeek 1214 Go/Zen/Fast, and keeps -free at $0", () => {
    // Paid Muse Ember 1.1: $0.07/1M uncached in, $0.002/1M cached in, $0.35/1M out
    expect(
      estimateAiUsageCostUsd({
        provider: "https://api.meta.ai",
        model: "muse-ember-1.1",
        inputTokens: 2_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.07 + 0.002 + 0.35, 8);

    // OpenRouter vendor-prefixed Muse Ember 1.1 matches the same rates
    expect(
      estimateAiUsageCostUsd({
        provider: "https://openrouter.ai",
        model: "meta/muse-ember-1.1",
        inputTokens: 2_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.07 + 0.002 + 0.35, 8);

    // Free promo routes stay $0
    expect(
      estimateAiUsageCostUsd({
        provider: "https://opencode.ai",
        model: "muse-ember-1.1-free",
        inputTokens: 5_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 500_000,
      }),
    ).toBe(0);
    expect(
      estimateAiUsageCostUsd({
        provider: "https://openrouter.ai",
        model: "meta/muse-ember-1.1:free",
        inputTokens: 5_000_000,
        outputTokens: 500_000,
      }),
    ).toBe(0);

    // DeepSeek 1214 on OpenCode Go: $0.15 / $0.003 / $0.60
    expect(
      estimateAiUsageCostUsd({
        provider: "https://opencode.ai",
        model: "deepseek-v4.1-flash",
        inputTokens: 2_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.15 + 0.003 + 0.6, 8);

    // DeepSeek 1214 on OpenRouter: $0.15 / $0.003 / $0.60
    expect(
      estimateAiUsageCostUsd({
        provider: "https://openrouter.ai",
        model: "deepseek/deepseek-v4.1-flash-1214",
        inputTokens: 2_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.15 + 0.003 + 0.6, 8);

    // DeepSeek 1214 on OpenCode Zen: $0.12 / $0.0024 / $0.48
    expect(
      estimateAiUsageCostUsd({
        provider: "https://opencode.ai/zen",
        model: "deepseek-v4.1-flash",
        inputTokens: 2_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.12 + 0.0024 + 0.48, 8);

    // DeepSeek 1214 Fast: $0.60 / $0.012 / $2.40
    expect(
      estimateAiUsageCostUsd({
        provider: "https://opencode.ai/zen",
        model: "deepseek-v4.1-flash-fast",
        inputTokens: 2_000_000,
        cachedInputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(0.6 + 0.012 + 2.4, 8);
  });
});

describe("retired-model route access message compatibility", () => {
  it("classifies both current and earlier persisted route 404 messages as route failures", () => {
    expect(isAiProviderAccessMessage(AI_ACCESS_MESSAGES.route)).toBe(true);
    expect(aiProviderAccessReasonFromMessage(AI_ACCESS_MESSAGES.route)).toBe(
      "route",
    );
    expect(AI_ACCESS_MESSAGES.route).toContain("muse-ember-1.1");
    expect(AI_ACCESS_MESSAGES.route).toContain("deepseek-v4.1-flash");

    const priorRouteMessage =
      "The AI service no longer serves the selected model or route (HTTP 404), so the AI could not do this and nothing was changed. Choose an available model in Settings > AI, such as muse-ember-1.1 or deepseek-v4.1-flash. Nestor picks this up again by itself once the AI answers.";
    expect(isAiProviderAccessMessage(priorRouteMessage)).toBe(true);
    expect(aiProviderAccessReasonFromMessage(priorRouteMessage)).toBe("route");
  });
});
