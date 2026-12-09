// @vitest-environment jsdom
import {
  AiStageOverridesSchema,
  type AiProviderControlState,
  type AiUsageSummary,
  type DesktopAiBridge,
  type TestAiConnectionResult,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsAiProviderSection } from "./settings-ai-provider-section";

function makeControlState(
  overrides: Partial<AiProviderControlState> = {},
): AiProviderControlState {
  return {
    settings: {
      configuredInApp: false,
      providerId: "opencode_go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "chat_completions",
      model: "deepseek-v4.1-flash",
      reasoningEffort: "high",
      stageOverrides: {},
      updatedAt: null,
    },
    effective: {
      providerId: "opencode_go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "chat_completions",
      model: "deepseek-v4.1-flash",
      reasoningEffort: "high",
      source: "env",
      hasApiKey: true,
      keySource: "env",
      maskedKey: "••••4321",
    },
    encryptionAvailable: true,
    keys: [
      {
        providerId: "opencode_go",
        source: "env",
        maskedKey: "••••4321",
        hasSavedKey: false,
        hasEnvKey: true,
        updatedAt: null,
      },
      {
        providerId: "deepseek",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
      {
        providerId: "openai",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
      {
        providerId: "anthropic",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
      {
        providerId: "custom",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
    ],
    envSummary: {
      hasApiKey: true,
      baseUrl: "https://opencode.ai/zen/go/v1",
      model: "deepseek-v4.1-flash",
      apiMode: "chat_completions",
      reasoningEffort: "high",
    },
    ...overrides,
  };
}

function makeUsageSummary(): AiUsageSummary {
  return {
    generatedAt: "2026-12-09T12:00:00.000Z",
    windowDays: 30,
    today: {
      calls: 42,
      okCalls: 41,
      errorCalls: 1,
      cancelledCalls: 0,
      inputTokens: 1_000_000,
      cachedInputTokens: 820_000,
      outputTokens: 50_000,
      reasoningTokens: 35_000,
      cacheHitRate: 0.82,
      reasoningShare: 0.7,
      estimatedCostUsd: 0.42,
    },
    last7d: {
      calls: 420,
      okCalls: 415,
      errorCalls: 3,
      cancelledCalls: 2,
      inputTokens: 12_000_000,
      cachedInputTokens: 9_600_000,
      outputTokens: 600_000,
      reasoningTokens: 420_000,
      cacheHitRate: 0.8,
      reasoningShare: 0.7,
      estimatedCostUsd: 4.85,
    },
    last30d: {
      calls: 1_200,
      okCalls: 1_190,
      errorCalls: 5,
      cancelledCalls: 5,
      inputTokens: 40_000_000,
      cachedInputTokens: 32_000_000,
      outputTokens: 2_000_000,
      reasoningTokens: 1_440_000,
      cacheHitRate: 0.8,
      reasoningShare: 0.72,
      estimatedCostUsd: 14.95,
    },
    byStage: [
      {
        stage: "discovery",
        calls: 600,
        inputTokens: 20_000_000,
        cachedInputTokens: 15_000_000,
        outputTokens: 800_000,
        reasoningTokens: 500_000,
        estimatedCostUsd: 6.4,
      },
      {
        stage: "fit",
        calls: 300,
        inputTokens: 10_000_000,
        cachedInputTokens: 8_000_000,
        outputTokens: 600_000,
        reasoningTokens: 500_000,
        estimatedCostUsd: 4.1,
      },
      {
        stage: "writing",
        calls: 150,
        inputTokens: 5_000_000,
        cachedInputTokens: 4_000_000,
        outputTokens: 400_000,
        reasoningTokens: 300_000,
        estimatedCostUsd: 2.95,
      },
      {
        stage: "apply",
        calls: 150,
        inputTokens: 5_000_000,
        cachedInputTokens: 5_000_000,
        outputTokens: 200_000,
        reasoningTokens: 140_000,
        estimatedCostUsd: 1.5,
      },
    ],
    byPurpose: [],
    byModel: [],
    bySite: [],
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "nestor");
});

describe("SettingsAiProviderSection", () => {
  it("renders spend summary, masked key status, per-stage routing saves, and connection test without exposing raw keys", async () => {
    let currentState = makeControlState();
    const updateSettings = vi.fn(
      (input: Parameters<DesktopAiBridge["updateSettings"]>[0]) => {
        currentState = {
          ...currentState,
          settings: {
            ...currentState.settings,
            configuredInApp: input.configuredInApp ?? true,
            providerId: input.providerId ?? currentState.settings.providerId,
            baseUrl:
              input.baseUrl !== undefined
                ? input.baseUrl
                : currentState.settings.baseUrl,
            apiMode: input.apiMode ?? currentState.settings.apiMode,
            model: input.model ?? currentState.settings.model,
            reasoningEffort:
              input.reasoningEffort ?? currentState.settings.reasoningEffort,
            stageOverrides: input.stageOverrides
              ? AiStageOverridesSchema.parse(input.stageOverrides)
              : currentState.settings.stageOverrides,
            updatedAt: "2026-12-09T12:05:00.000Z",
          },
          effective: {
            ...currentState.effective,
            source: input.configuredInApp ? "in_app" : "env",
            providerId: input.providerId ?? currentState.effective.providerId,
            model: input.model ?? currentState.effective.model,
          },
        };
        return Promise.resolve(currentState);
      },
    );
    const saveApiKey = vi.fn(() => {
      currentState = {
        ...currentState,
        keys: currentState.keys.map((k) =>
          k.providerId === "deepseek"
            ? {
                ...k,
                source: "keychain",
                maskedKey: "••••9999",
                hasSavedKey: true,
              }
            : k,
        ),
      };
      return Promise.resolve(currentState);
    });
    const testConnection = vi.fn<DesktopAiBridge["testConnection"]>(() =>
      Promise.resolve<TestAiConnectionResult>({
        ok: true,
        kind: "ok",
        provider: "https://api.deepseek.com",
        model: "deepseek-chat",
        latencyMs: 185,
        message: "Connected to deepseek-chat (185 ms).",
        actionUrl: null,
      }),
    );

    const bridge: DesktopAiBridge = {
      getState: vi.fn(() => Promise.resolve(currentState)),
      updateSettings,
      saveApiKey,
      clearApiKey: vi.fn(() => Promise.resolve(currentState)),
      testConnection,
      getUsageSummary: vi.fn(() => Promise.resolve(makeUsageSummary())),
      getSearchUsage: vi.fn(),
      getSiteYieldMetrics: vi.fn(),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { ai: bridge },
    });

    render(<SettingsAiProviderSection />);

    expect((await screen.findByTestId("ai-spend-today")).textContent).toBe(
      "$0.42",
    );
    expect(screen.getByTestId("ai-spend-7d").textContent).toBe("$4.85");
    expect(screen.getByTestId("ai-spend-30d").textContent).toBe("$14.95");
    expect(screen.getByTestId("ai-efficiency-30d").textContent).toBe(
      "80% cached",
    );
    expect(screen.getByText(/Using \.env\.local \(••••4321\)/u)).toBeTruthy();

    // Switch primary provider to DeepSeek Direct and enter a key (password input).
    fireEvent.change(screen.getByLabelText("AI provider"), {
      target: { value: "deepseek" },
    });
    const keyInput = screen.getByLabelText<HTMLInputElement>(
      "API key for DeepSeek Direct",
    );
    expect(keyInput.type).toBe("password");
    fireEvent.change(keyInput, {
      target: { value: "sk-secret-deepseek-9999" },
    });

    // Configure per-stage override for Resume writing -> OpenAI gpt-6.2-sol.
    const writingRow = screen.getByTestId("settings-ai-stage-writing");
    fireEvent.change(
      within(writingRow).getByLabelText("Resume writing provider"),
      {
        target: { value: "openai" },
      },
    );
    fireEvent.change(
      within(writingRow).getByLabelText("Resume writing effort"),
      {
        target: { value: "xhigh" },
      },
    );

    // Test connection works cleanly before saving.
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(
      (await screen.findByTestId("settings-ai-connection-result")).textContent,
    ).toContain("Connected to deepseek-chat (185 ms).");

    // Save AI settings persists encrypted key + stage routing, clears password field.
    fireEvent.click(screen.getByRole("button", { name: "Save AI settings" }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledOnce());
    expect(saveApiKey).toHaveBeenCalledWith({
      providerId: "deepseek",
      apiKey: "sk-secret-deepseek-9999",
    });
    const savedPayload = updateSettings.mock.calls[0]?.[0] as
      | {
          configuredInApp?: boolean;
          providerId?: string;
          model?: string;
          stageOverrides?: {
            writing?: {
              providerId?: string;
              model?: string;
              reasoningEffort?: string;
            };
          };
        }
      | undefined;
    expect(savedPayload).toMatchObject({
      configuredInApp: true,
      providerId: "deepseek",
      model: "deepseek-chat",
      stageOverrides: {
        writing: {
          providerId: "openai",
          model: "gpt-6.2-sol",
          reasoningEffort: "xhigh",
        },
      },
    });
    expect(keyInput.value).toBe("");
    expect(document.body.textContent).not.toContain("sk-secret-deepseek-9999");
  });
});
