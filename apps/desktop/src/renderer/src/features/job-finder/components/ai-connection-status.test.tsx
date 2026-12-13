// @vitest-environment jsdom
import type {
  AiProviderControlState,
  DesktopAiBridge,
} from "@nestor/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiConnectionStatus,
  describeAiConnectionState,
} from "./ai-connection-status";

function makeState(
  overrides: {
    effective?: Partial<AiProviderControlState["effective"]>;
    settings?: Partial<AiProviderControlState["settings"]>;
  } = {},
): AiProviderControlState {
  return {
    settings: {
      configuredInApp: false,
      providerId: "opencode_go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "responses",
      model: "muse-ember-1.1-free",
      reasoningEffort: "high",
      stageOverrides: {},
      updatedAt: null,
      ...overrides.settings,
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
      ...overrides.effective,
    },
    encryptionAvailable: true,
    keys: [],
    envSummary: {
      hasApiKey: false,
      baseUrl: null,
      model: null,
      apiMode: null,
      reasoningEffort: null,
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "nestor");
});

describe("describeAiConnectionState", () => {
  it("reports the free bundled provider as ready with no API key needed", () => {
    const result = describeAiConnectionState(makeState());
    expect(result).toEqual({
      kind: "bundled_free",
      tone: "ready",
      summary:
        "AI: OpenCode Go (muse-ember-1.1-free) — free bundled provider, no API key needed.",
      actionLabel: "Settings > AI",
    });
  });

  it("reports in-app free OpenCode Go configuration without demanding a key", () => {
    const result = describeAiConnectionState(
      makeState({
        settings: { configuredInApp: true },
        effective: { source: "in_app", hasApiKey: false, keySource: "none" },
      }),
    );
    expect(result.kind).toBe("bundled_free");
    expect(result.tone).toBe("ready");
    expect(result.summary).toContain("configured in Settings");
    expect(result.summary).toContain("no API key needed");
  });

  it("reports personal providers configured in Settings or .env.local with credentials", () => {
    const inAppOpenAi = describeAiConnectionState(
      makeState({
        settings: {
          configuredInApp: true,
          providerId: "openai",
          model: "gpt-6.2-sol",
        },
        effective: {
          providerId: "openai",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-6.2-sol",
          source: "in_app",
          hasApiKey: true,
          keySource: "keychain",
          maskedKey: "••••1234",
        },
      }),
    );
    expect(inAppOpenAi).toMatchObject({
      kind: "in_app",
      tone: "ready",
      summary:
        "AI: OpenAI (gpt-6.2-sol) — configured in Settings with API key in OS keychain.",
    });

    const envAnthropic = describeAiConnectionState(
      makeState({
        effective: {
          providerId: "anthropic",
          baseUrl: "https://api.anthropic.com/v1",
          apiMode: "messages",
          model: "claude-opus-5-5",
          source: "env",
          hasApiKey: true,
          keySource: "env",
          maskedKey: "••••5678",
        },
      }),
    );
    expect(envAnthropic).toMatchObject({
      kind: "env",
      tone: "ready",
      summary:
        "AI: Anthropic (claude-opus-5-5) — configured via .env.local with API key.",
    });
  });

  it("reports missing credentials for personal or paid providers and incomplete custom providers", () => {
    const missingOpenAi = describeAiConnectionState(
      makeState({
        settings: {
          configuredInApp: true,
          providerId: "openai",
          model: "gpt-6.2-sol",
        },
        effective: {
          providerId: "openai",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-6.2-sol",
          source: "in_app",
          hasApiKey: false,
          keySource: "none",
        },
      }),
    );
    expect(missingOpenAi).toMatchObject({
      kind: "missing_credentials",
      tone: "warning",
    });
    expect(missingOpenAi.summary).toContain("OpenAI (gpt-6.2-sol)");
    expect(missingOpenAi.summary).toContain("without an API key");

    const missingPaidOpenCode = describeAiConnectionState(
      makeState({
        settings: {
          configuredInApp: true,
          providerId: "opencode_go",
          model: "muse-ember-1.1",
        },
        effective: {
          providerId: "opencode_go",
          model: "muse-ember-1.1",
          source: "in_app",
          hasApiKey: false,
          keySource: "none",
        },
      }),
    );
    expect(missingPaidOpenCode.kind).toBe("missing_credentials");
    expect(missingPaidOpenCode.tone).toBe("warning");

    const missingCustom = describeAiConnectionState(
      makeState({
        settings: {
          configuredInApp: true,
          providerId: "custom",
          model: "",
        },
        effective: {
          providerId: "custom",
          baseUrl: "https://proxy.example.test/v1",
          model: "",
          source: "in_app",
          hasApiKey: false,
          keySource: "none",
        },
      }),
    );
    expect(missingCustom.kind).toBe("missing_credentials");
    expect(missingCustom.summary).toContain("without a model or API key");
  });
});

describe("AiConnectionStatus", () => {
  it("reads only getState (no network probe or writes) and routes to Settings > AI", async () => {
    const getState = vi.fn(() => Promise.resolve(makeState()));
    const updateSettings = vi.fn();
    const saveApiKey = vi.fn();
    const testConnection = vi.fn();
    const bridge: DesktopAiBridge = {
      getState,
      updateSettings,
      saveApiKey,
      clearApiKey: vi.fn(),
      testConnection,
      getUsageSummary: vi.fn(),
      getSearchUsage: vi.fn(),
      getSiteYieldMetrics: vi.fn(),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { ai: bridge },
    });
    const onOpenSettings = vi.fn();

    render(
      <AiConnectionStatus onOpenSettings={onOpenSettings} surface="setup" />,
    );

    const status = await screen.findByText(/free bundled provider, no API key needed/i);
    const root = status.closest("[data-ai-connection-status]");
    expect(root?.getAttribute("data-ai-connection-status")).toBe("bundled_free");
    expect(root?.getAttribute("data-ai-connection-tone")).toBe("ready");
    expect(root?.getAttribute("data-ai-connection-surface")).toBe("setup");

    fireEvent.click(screen.getByRole("button", { name: "Settings > AI" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(getState).toHaveBeenCalledOnce();
    expect(testConnection).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
    expect(saveApiKey).not.toHaveBeenCalled();
  });

  it("renders nothing when the AI bridge is unavailable", () => {
    const { container } = render(
      <AiConnectionStatus onOpenSettings={vi.fn()} surface="home" />,
    );
    expect(container.textContent).toBe("");
  });
});
