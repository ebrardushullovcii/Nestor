// @vitest-environment jsdom
import {
  AiStageOverridesSchema,
  type AiProviderControlState,
  type AiUsageSummary,
  type DesktopAiBridge,
  type TestAiConnectionResult,
} from "@nestor/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createKeptRouteVisibility,
  KeptRouteVisibilityContext,
} from "@renderer/features/job-finder/lib/kept-route-visibility";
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
  window.localStorage.clear();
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

  it("says No API key configured on a cold-start OpenCode Go free route with no bundled key, and refreshes spend each time the kept screen is shown again", async () => {
    // A fresh install: bundled free model selected, but no key anywhere.
    const state = makeControlState({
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
    const getUsageSummary = vi.fn(() => Promise.resolve(makeUsageSummary()));
    const bridge: DesktopAiBridge = {
      getState: vi.fn(() => Promise.resolve(state)),
      updateSettings: vi.fn(),
      saveApiKey: vi.fn(),
      clearApiKey: vi.fn(),
      testConnection: vi.fn(),
      getUsageSummary,
      getSearchUsage: vi.fn(),
      getSiteYieldMetrics: vi.fn(),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { ai: bridge },
    });
    const visibility = createKeptRouteVisibility(false);
    render(
      <KeptRouteVisibilityContext.Provider value={visibility}>
        <SettingsAiProviderSection />
      </KeptRouteVisibilityContext.Provider>,
    );

    expect(await screen.findByText("No API key configured")).toBeTruthy();
    expect(screen.queryByText("Optional for bundled route")).toBeNull();
    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledTimes(1));
    expect(getUsageSummary).toHaveBeenLastCalledWith({ windowDays: 30 });

    // Hidden behind another screen: no reads while it can't be seen.
    act(() => visibility.setHidden(true));
    expect(getUsageSummary).toHaveBeenCalledTimes(1);
    // Shown again: spend is read afresh without any press.
    act(() => visibility.setHidden(false));
    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledTimes(2));
    act(() => visibility.setHidden(true));
    act(() => visibility.setHidden(false));
    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledTimes(3));
    // The key status never flips to the bundled wording along the way.
    expect(screen.getByText("No API key configured")).toBeTruthy();
    expect(screen.queryByText("Optional for bundled route")).toBeNull();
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
        hasApiKey: true,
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

  it("supports 1-click paid migration on 404 without losing stage overrides, tracks informational monthly budget, provider quota, and cost per application", async () => {
    let currentState = makeControlState({
      settings: {
        configuredInApp: true,
        providerId: "opencode_go",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "responses",
        model: "muse-ember-1.1-free",
        reasoningEffort: "high",
        stageOverrides: {
          writing: {
            providerId: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiMode: "responses",
            model: "gpt-6.2-sol",
            reasoningEffort: "xhigh",
          },
        },
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
      effective: {
        providerId: "opencode_go",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "responses",
        model: "muse-ember-1.1-free",
        reasoningEffort: "high",
        source: "in_app",
        hasApiKey: true,
        keySource: "keychain",
        maskedKey: "••••4321",
      },
      keys: [
        ...makeControlState().keys,
        {
          providerId: "meta_ai",
          source: "none",
          maskedKey: null,
          hasSavedKey: false,
          hasEnvKey: false,
          updatedAt: null,
        },
        {
          providerId: "opencode_zen",
          source: "none",
          maskedKey: null,
          hasSavedKey: false,
          hasEnvKey: false,
          updatedAt: null,
        },
        {
          providerId: "openrouter",
          source: "none",
          maskedKey: null,
          hasSavedKey: false,
          hasEnvKey: false,
          updatedAt: null,
        },
      ],
    });
    const updateSettings = vi.fn(
      (input: Parameters<DesktopAiBridge["updateSettings"]>[0]) => {
        currentState = {
          ...currentState,
          settings: {
            ...currentState.settings,
            configuredInApp:
              input.configuredInApp ?? currentState.settings.configuredInApp,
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
          },
        };
        return Promise.resolve(currentState);
      },
    );
    const testConnection = vi
      .fn<DesktopAiBridge["testConnection"]>()
      .mockResolvedValueOnce({
        ok: false,
        kind: "invalid_request",
        httpStatus: 404,
        provider: "https://opencode.ai",
        model: "muse-ember-1.1-free",
        latencyMs: 95,
        message:
          "Model muse-ember-1.1-free not found — this model or promo route may have ended.",
        actionUrl: null,
        providerQuota: null,
      })
      .mockResolvedValueOnce({
        ok: true,
        kind: "ok",
        httpStatus: 200,
        provider: "https://api.meta.ai",
        model: "muse-ember-1.1",
        latencyMs: 140,
        message: "Connected to muse-ember-1.1 (140 ms).",
        actionUrl: null,
        providerQuota: {
          billingSource: "meta_ai",
          remainingUsd: 18.5,
          limitUsd: 25,
          usedUsd: 6.5,
          requestAllowanceUsd: 0.0004,
          rateLimitRemainingRequests: 149,
          rateLimitLimitRequests: 150,
          rateLimitRemainingTokens: 2_998_000,
          rateLimitLimitTokens: 3_000_000,
          summary: "$18.50 remaining of $25.00",
          observedAt: "2026-12-15T12:00:00.000Z",
        },
      });
    const usage = {
      ...makeUsageSummary(),
      byModel: [
        {
          provider: "https://api.meta.ai",
          model: "muse-ember-1.1",
          calls: 250,
          inputTokens: 10_000_000,
          cachedInputTokens: 8_000_000,
          outputTokens: 500_000,
          reasoningTokens: 300_000,
          estimatedCostUsd: 14.95,
        },
      ],
    };
    const bridge: DesktopAiBridge = {
      getState: vi.fn(() => Promise.resolve(currentState)),
      updateSettings,
      saveApiKey: vi.fn(() => Promise.resolve(currentState)),
      clearApiKey: vi.fn(() => Promise.resolve(currentState)),
      testConnection,
      getUsageSummary: vi.fn(() => Promise.resolve(usage)),
      getSearchUsage: vi.fn(),
      // Per-site yields double count jobs listed on several sites; they are
      // not the cost-per-application denominator.
      getSiteYieldMetrics: vi.fn(() =>
        Promise.resolve({
          windowDays: 30,
          generatedAt: "2026-12-15T12:00:00.000Z",
          bySiteId: {
            "1": {
              siteId: 1,
              windowDays: 30,
              spendUsd: 10,
              aiCalls: 500,
              jobsFound: 100,
              fit65Found: 30,
              costPerFit65Usd: 0.33,
              applicationsStarted: 70,
              applicationsSubmitted: 60,
              submitRate: 0.86,
            },
          },
        }),
      ),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      // Home's 30-day sent count: 40 applied + 5 replied + 5 rejected = 50
      // (the 3 still applying and 2 not sent are not sends).
      value: {
        ai: bridge,
        home: {
          summary: vi.fn(() =>
            Promise.resolve({
              recent: {
                applying: 3,
                not_sent: 2,
                applied: 40,
                replied: 5,
                assessment: 0,
                interview: 0,
                offer: 0,
                rejected: 5,
                withdrawn: 0,
                no_reply: 0,
              },
            }),
          ),
        },
      },
    });

    render(<SettingsAiProviderSection />);

    // Cost per application ($14.95 / Home's 50 sent = $0.30) and model breakdown render.
    await waitFor(() =>
      expect(screen.getByTestId("ai-cost-per-application").textContent).toBe(
        "$0.30",
      ),
    );
    expect(
      screen.getByTestId("ai-cost-per-application").parentElement?.textContent,
    ).toContain("50 sent in the last 30 days");
    expect(screen.getByTestId("ai-model-breakdown").textContent).toContain(
      "muse-ember-1.1",
    );

    // Optional informational monthly budget target shows progress & remaining dollars.
    // Clear keeps its place while hidden, so the presets never shift.
    const clear = screen
      .getAllByRole("button", { hidden: true })
      .find((button) => button.textContent === "Clear")!;
    expect(clear.className).toContain("invisible");
    expect(clear.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "$25" }));
    expect(screen.getByRole("button", { name: "Clear" })).toBe(clear);
    expect(clear.className).not.toContain("invisible");
    expect(screen.getByTestId("ai-budget-remaining").textContent).toBe(
      "$10.05 left of $25.00",
    );
    const budgetFill = () =>
      screen.getByRole("progressbar", { name: "Monthly AI budget usage" })
        .firstElementChild!.className;
    // Under 80% of the target: the pine accent.
    expect(budgetFill()).toContain("bg-primary");

    // Selecting a lower target reports over-target clearly without blocking.
    fireEvent.click(screen.getByRole("button", { name: "$10" }));
    expect(screen.getByTestId("ai-budget-remaining").textContent).toBe(
      "$4.95 over $10.00 target",
    );
    // Near or over the target: the theme's warning token, never a raw
    // palette colour that loses contrast on the light track.
    expect(budgetFill()).toContain("bg-(--warning-text)");
    // $14.95 of a $17 target is 88%: near the target, the same token.
    fireEvent.change(screen.getByLabelText("Monthly budget target (USD)"), {
      target: { value: "17" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Set" }));
    expect(screen.getByTestId("ai-budget-remaining").textContent).toBe(
      "$2.05 left of $17.00",
    );
    expect(budgetFill()).toContain("bg-(--warning-text)");
    expect(budgetFill()).not.toMatch(/\bbg-amber-\d+/u);
    fireEvent.click(screen.getByRole("button", { name: "$10" }));

    // Hit 404 on Test connection -> recovery banner switches in 1 click to Meta Model API muse-ember-1.1.
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(
      (await screen.findByTestId("settings-ai-paid-switch-banner")).textContent,
    ).toContain("HTTP 404");

    fireEvent.click(
      screen.getByRole("button", { name: "Meta Model API · muse-ember-1.1" }),
    );
    expect(screen.getByLabelText<HTMLSelectElement>("AI provider").value).toBe(
      "meta_ai",
    );
    expect(screen.getByLabelText<HTMLInputElement>("AI model").value).toBe(
      "muse-ember-1.1",
    );
    expect(
      screen.getByLabelText<HTMLInputElement>("Endpoint base URL").value,
    ).toBe("https://api.meta.ai/v1");
    expect(
      screen.getByLabelText<HTMLSelectElement>("API protocol").value,
    ).toBe("responses");

    // Stage overrides survived the 1-click switch untouched.
    fireEvent.click(screen.getByRole("button", { name: "Save AI settings" }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledOnce());
    expect(updateSettings.mock.calls[0]?.[0]).toMatchObject({
      providerId: "meta_ai",
      baseUrl: "https://api.meta.ai/v1",
      apiMode: "responses",
      model: "muse-ember-1.1",
      reasoningEffort: "high",
      stageOverrides: {
        writing: {
          providerId: "openai",
          model: "gpt-6.2-sol",
          reasoningEffort: "xhigh",
        },
      },
    });

    // Live quota check renders provider-reported remaining balance & rate limits.
    fireEvent.click(screen.getByRole("button", { name: "Check live quota" }));
    await waitFor(() =>
      expect(screen.getByTestId("ai-provider-quota").textContent).toContain(
        "$18.50 remaining of $25.00",
      ),
    );
    expect(screen.getByTestId("ai-provider-quota").textContent).toContain(
      "149/150 req/min left",
    );
  });
});
