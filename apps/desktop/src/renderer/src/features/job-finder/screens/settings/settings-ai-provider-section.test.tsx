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

  it("respects bundled AI without requiring an API key, never auto-saves on edit or unmount, and handles later edits and discard", async () => {
    let currentState = makeControlState({
      settings: {
        configuredInApp: false,
        providerId: "opencode_go",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "responses",
        model: "muse-ember-1.1-free",
        reasoningEffort: "high",
        stageOverrides: {},
        updatedAt: null,
      },
      effective: {
        providerId: "opencode_go",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "responses",
        model: "muse-ember-1.1-free",
        reasoningEffort: "high",
        source: "default",
        hasApiKey: false,
        keySource: "none",
        maskedKey: null,
      },
      keys: makeControlState().keys.map((entry) => ({
        ...entry,
        source: "none" as const,
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
      })),
    });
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
            updatedAt: "2026-12-12T10:00:00.000Z",
          },
          effective: {
            ...currentState.effective,
            source: input.configuredInApp ? "in_app" : "default",
            providerId: input.providerId ?? currentState.effective.providerId,
            model: input.model ?? currentState.effective.model,
            reasoningEffort:
              input.reasoningEffort ?? currentState.effective.reasoningEffort,
          },
        };
        return Promise.resolve(currentState);
      },
    );
    const saveApiKey = vi.fn(() => Promise.resolve(currentState));
    const bridge: DesktopAiBridge = {
      getState: vi.fn(() => Promise.resolve(currentState)),
      updateSettings,
      saveApiKey,
      clearApiKey: vi.fn(() => Promise.resolve(currentState)),
      testConnection: vi.fn(),
      getUsageSummary: vi.fn(() => Promise.resolve(makeUsageSummary())),
      getSearchUsage: vi.fn(),
      getSiteYieldMetrics: vi.fn(),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { ai: bridge },
    });

    const view = render(<SettingsAiProviderSection />);

    expect(
      await screen.findByText("Optional for bundled route"),
    ).toBeTruthy();

    // Editing shows unsaved state; reverting back clears it without calling IPC.
    const effortSelect = screen.getByLabelText<HTMLSelectElement>(
      "Default reasoning effort",
    );
    fireEvent.change(effortSelect, { target: { value: "medium" } });
    expect(screen.getByTestId("settings-ai-provider-unsaved")).toBeTruthy();
    expect(updateSettings).not.toHaveBeenCalled();

    fireEvent.change(effortSelect, { target: { value: "high" } });
    expect(screen.queryByTestId("settings-ai-provider-unsaved")).toBeNull();

    // Discard changes resets unsaved provider selection without saving.
    fireEvent.change(screen.getByLabelText("AI provider"), {
      target: { value: "openai" },
    });
    expect(screen.getByTestId("settings-ai-provider-unsaved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByLabelText<HTMLSelectElement>("AI provider").value).toBe(
      "opencode_go",
    );
    expect(screen.queryByTestId("settings-ai-provider-unsaved")).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();

    // Save works with NO API key required (bundled / free / local route).
    fireEvent.change(effortSelect, { target: { value: "medium" } });
    fireEvent.click(screen.getByRole("button", { name: "Save AI settings" }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(saveApiKey).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/AI provider and routing saved/u),
    ).toBeTruthy();

    // Later edit clears prior saved status and re-enables saving.
    fireEvent.change(effortSelect, { target: { value: "xhigh" } });
    expect(screen.queryByText(/AI provider and routing saved/u)).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Save AI settings",
      }).disabled,
    ).toBe(false);

    // Unmounting never silently commits unsaved provider edits.
    view.unmount();
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });

  it("validates invalid base URL before touching keychain and saves a key alone without overriding bundled routing", async () => {
    let currentState = makeControlState();
    const updateSettings = vi.fn(() => Promise.resolve(currentState));
    const saveApiKey = vi.fn(() => {
      currentState = {
        ...currentState,
        keys: currentState.keys.map((entry) =>
          entry.providerId === "opencode_go"
            ? {
                ...entry,
                source: "keychain" as const,
                maskedKey: "••••7777",
                hasSavedKey: true,
              }
            : entry,
        ),
      };
      return Promise.resolve(currentState);
    });
    const bridge: DesktopAiBridge = {
      getState: vi.fn(() => Promise.resolve(currentState)),
      updateSettings,
      saveApiKey,
      clearApiKey: vi.fn(() => Promise.resolve(currentState)),
      testConnection: vi.fn(),
      getUsageSummary: vi.fn(() => Promise.resolve(makeUsageSummary())),
      getSearchUsage: vi.fn(),
      getSiteYieldMetrics: vi.fn(),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { ai: bridge },
    });

    render(<SettingsAiProviderSection />);
    await screen.findByTestId("settings-ai-provider-form");

    // Invalid base URL + pasted key: rejects before saving key or settings.
    fireEvent.change(screen.getByLabelText("Endpoint base URL"), {
      target: { value: "not-a-valid-url" },
    });
    const keyInput = screen.getByLabelText<HTMLInputElement>(
      "API key for OpenCode Go",
    );
    fireEvent.change(keyInput, { target: { value: "sk-key-7777" } });
    fireEvent.click(screen.getByRole("button", { name: "Save AI settings" }));

    expect(
      await screen.findByText(/http or https URL without embedded credentials/i),
    ).toBeTruthy();
    expect(saveApiKey).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();

    // Fix URL back to saved value so only the key is pending: saving commits
    // only the key without overriding bundled/.env.local routing.
    fireEvent.change(screen.getByLabelText("Endpoint base URL"), {
      target: { value: "https://opencode.ai/zen/go/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save AI settings" }));

    await waitFor(() => expect(saveApiKey).toHaveBeenCalledOnce());
    expect(updateSettings).not.toHaveBeenCalled();
    expect(keyInput.value).toBe("");
    expect(document.body.textContent).not.toContain("sk-key-7777");
  });
});
