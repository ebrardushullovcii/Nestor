import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAiUsageStore, openJobStore } from "@nestor/db/job-store";
import {
  aiAccessBlocks,
  aiAccessStatus,
  onAiAccessRecheck,
  resetAiAccessState,
} from "@nestor/ai-providers/access-state";
import {
  createOpenAiCompatibleJobFinderAiClient,
  withModelUsageContext,
} from "@nestor/ai-providers";
import {
  AiCredentialsVault,
  type AiKeyEncryption,
} from "./ai-credentials-vault";
import { createAiProviderControlService } from "./ai-provider-control";
import {
  attachAiUsageSink,
  buildAiUsageRecordFromEvent,
  detachAiUsageSink,
} from "./ai-usage-sink";

vi.mock("electron", () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => "",
  },
}));

function fakeEncryption(available = true): AiKeyEncryption {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => (available ? "dpapi" : "basic_text"),
    encryptString: (value) =>
      Buffer.from(
        `ENC:${Buffer.from(value, "utf8").toString("base64")}`,
        "utf8",
      ),
    decryptString: (buf) => {
      const text = buf.toString("utf8");
      if (!text.startsWith("ENC:")) throw new Error("bad cipher");
      return Buffer.from(text.slice(4), "base64").toString("utf8");
    },
  };
}

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-ai-control-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetAiAccessState();
  detachAiUsageSink();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race on Windows.
    }
  }
});

describe("AiCredentialsVault and ai-provider-control", () => {
  it("retries one waiting task when the refusing account is replaced, without claiming it worked", async () => {
    const store = openJobStore(":memory:");
    try {
      const service = createAiProviderControlService({
        store,
        vault: new AiCredentialsVault(
          path.join(makeTempDir(), "ai-provider-keys.json"),
          fakeEncryption(),
        ),
        env: {
          NESTOR_AI_API_KEY: "refused-test-key",
          NESTOR_AI_BASE_URL: "https://opencode.ai/zen/go/v1",
          NESTOR_AI_MODEL: "deepseek-v4.1-flash",
        },
      });
      const request = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(() =>
          Promise.resolve(
            Response.json(
              { error: { message: "Insufficient balance." } },
              { status: 402 },
            ),
          ),
        );
      const call = () => {
        const route = service.resolveRouting().primary;
        return createOpenAiCompatibleJobFinderAiClient({
          ...route,
          apiKey: route.apiKey!,
          streaming: false,
        }).chatWithTools([{ role: "user", content: "test" }], []);
      };
      await expect(call()).rejects.toThrow();
      expect(aiAccessStatus()).toBe("blocked");
      const recheck = vi.fn(() => true);
      const other = vi.fn(() => true);
      onAiAccessRecheck(recheck);
      onAiAccessRecheck(other);
      service.saveApiKey({ providerId: "openai", apiKey: "unused-test-key" });
      service.saveApiKey({
        providerId: "opencode_go",
        apiKey: "refused-test-key",
      });
      expect(recheck).not.toHaveBeenCalled();
      expect(aiAccessBlocks()).toHaveLength(1);
      await expect(call()).rejects.toThrow();
      expect(request).toHaveBeenCalledTimes(1);

      service.saveApiKey({
        providerId: "opencode_go",
        apiKey: "replacement-test-key",
      });
      expect(aiAccessStatus()).toBe("unknown");
      expect(aiAccessBlocks()).toEqual([]);
      expect(recheck).toHaveBeenCalledOnce();
      expect(other).not.toHaveBeenCalled();
      request.mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        }),
      );
      await call();
      expect(aiAccessStatus()).toBe("available");
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      store.close();
    }
  });

  it("encrypts API keys outside SQLite, masks metadata, refuses plaintext when keychain is unavailable, and supports hybrid routing", () => {
    const dir = makeTempDir();
    const keyFile = path.join(dir, "ai-provider-keys.json");
    const store = openJobStore(":memory:");

    try {
      const unavailableVault = new AiCredentialsVault(
        keyFile,
        fakeEncryption(false),
      );
      expect(unavailableVault.available()).toBe(false);
      expect(() =>
        unavailableVault.saveKey("openai", "sk-secret-value-1234"),
      ).toThrow(/keychain/iu);

      const vault = new AiCredentialsVault(keyFile, fakeEncryption(true));
      const service = createAiProviderControlService({
        store,
        vault,
        env: {
          NESTOR_AI_API_KEY: "oc-env-key-7788",
          NESTOR_AI_BASE_URL: "https://opencode.ai/zen/go/v1",
          NESTOR_AI_MODEL: "deepseek-v4.1-flash",
        },
      });

      // Default falls back cleanly to .env.local with masked key only.
      const initial = service.getState();
      expect(initial.effective).toMatchObject({
        providerId: "opencode_go",
        model: "deepseek-v4.1-flash",
        source: "env",
        hasApiKey: true,
        keySource: "env",
        maskedKey: "••••7788",
      });
      expect(JSON.stringify(initial)).not.toContain("oc-env-key-7788");

      // Save an OpenAI key in OS keychain and verify zero plaintext on disk or in IPC state.
      const openAiSecret = "sk-live-openai-secret-9012";
      const afterKey = service.saveApiKey({
        providerId: "openai",
        apiKey: openAiSecret,
      });
      const rawDisk = readFileSync(keyFile, "utf8");
      expect(rawDisk).not.toContain(openAiSecret);
      expect(JSON.stringify(afterKey)).not.toContain(openAiSecret);
      expect(
        afterKey.keys.find((item) => item.providerId === "openai"),
      ).toMatchObject({
        source: "keychain",
        maskedKey: "••••9012",
        hasSavedKey: true,
      });

      // Configure hybrid routing: OpenCode Go primary (via .env.local key) + OpenAI writing stage (via keychain key).
      service.updateSettings({
        configuredInApp: true,
        providerId: "opencode_go",
        model: "deepseek-v4.1-flash",
        reasoningEffort: "low",
        stageOverrides: {
          writing: {
            providerId: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiMode: "responses",
            model: "gpt-6.2-sol",
            reasoningEffort: "high",
          },
        },
      });
      const routing = service.resolveRouting();
      expect(service.getState().writing).toEqual({
        providerId: "openai",
        model: "gpt-6.2-sol",
        hasApiKey: true,
      });
      expect(routing.useLegacyEnvClient).toBe(false);
      expect(routing.primary).toMatchObject({
        apiKey: "oc-env-key-7788",
        model: "deepseek-v4.1-flash",
        reasoningEffort: "low",
      });
      expect(routing.stages.writing).toMatchObject({
        apiKey: openAiSecret,
        baseUrl: "https://api.openai.com/v1",
        apiMode: "responses",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        overrideTaskEfforts: true,
      });

      // Clearing saved key removes it cleanly, and a cross-provider stage without its own key never inherits the primary key.
      const afterClear = service.clearApiKey({ providerId: "openai" });
      expect(afterClear.effective.hasApiKey).toBe(true);
      expect(afterClear.writing?.hasApiKey).toBe(false);
      expect(
        afterClear.keys.find((item) => item.providerId === "openai"),
      ).toMatchObject({
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
      });
      const routingWithoutOpenAiKey = service.resolveRouting();
      expect(routingWithoutOpenAiKey.stages.writing?.apiKey).toBeNull();

      // Mismatched custom endpoint URL under a named preset must not inherit that preset's env/keychain key.
      service.updateSettings({
        configuredInApp: true,
        providerId: "opencode_go",
        baseUrl: "https://other-host.example.test/v1",
        model: "deepseek-v4.1-flash",
        stageOverrides: {},
      });
      expect(service.resolveRouting().primary.apiKey).toBeNull();

      // A fit-only stage override while configuredInApp=false keeps primary on legacy .env.local client.
      service.updateSettings({
        configuredInApp: false,
        stageOverrides: {
          fit: { reasoningEffort: "low" },
        },
      });
      const fitOnlyRouting = service.resolveRouting();
      expect(fitOnlyRouting.useLegacyEnvClient).toBe(true);
      expect(fitOnlyRouting.stages.fit).toMatchObject({
        apiKey: "oc-env-key-7788",
        reasoningEffort: "low",
        overrideTaskEfforts: true,
      });
    } finally {
      store.close();
    }
  });

  it("persists live model requests into SQLite ai_usage through attachAiUsageSink and stays non-blocking after store close", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: "ok" },
                finish_reason: "stop",
              },
            ],
            usage: {
              prompt_tokens: 20_000,
              completion_tokens: 2_000,
              prompt_tokens_details: { cached_tokens: 10_000 },
              completion_tokens_details: { reasoning_tokens: 1_500 },
            },
          }),
          { headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const store = openJobStore(":memory:");
    attachAiUsageSink(store);
    const client = createOpenAiCompatibleJobFinderAiClient({
      apiKey: "test-key",
      baseUrl: "https://opencode.ai/zen/go/v1",
      model: "deepseek-v4.1-flash",
      apiMode: "chat_completions",
      reasoningEffort: "high",
      streaming: false,
      retryBaseDelayMs: 0,
    });

    try {
      await withModelUsageContext(
        { searchId: "s-42", siteId: 7, jobId: 101 },
        () =>
          client.chatWithTools([{ role: "user", content: "test" }], [], {
            reasoningTask: "fit_batch",
          }),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const summary = createAiUsageStore(store).summary();
      expect(summary.today.calls).toBe(1);
      expect(summary.today.inputTokens).toBe(20_000);
      expect(summary.today.cachedInputTokens).toBe(10_000);
      expect(summary.today.outputTokens).toBe(2_000);
      expect(summary.today.reasoningTokens).toBe(1_500);
      expect(summary.today.estimatedCostUsd).toBeGreaterThan(0);
      expect(summary.bySite).toHaveLength(1);
      expect(summary.bySite[0]!.siteId).toBe(7);

      // Verbose <task>:<tool-list> purposes normalize cleanly and classify into the right stage.
      const chatRecord = buildAiUsageRecordFromEvent(
        {
          requestId: "chat-long-1",
          attempt: 1,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          provider: "https://opencode.ai",
          model: "deepseek-v4.1-flash",
          purpose: `chat:${"read_profile_context:".repeat(20)}finish_task`,
          inputTokens: 100,
          cachedInputTokens: 0,
          outputTokens: 20,
          reasoningTokens: 0,
          outcome: "completed",
        },
        {},
      );
      expect(chatRecord.purpose).toBe("assistant_chat");
      expect(createAiUsageStore(store).record(chatRecord)).toBe(true);

      const fitToolRecord = buildAiUsageRecordFromEvent(
        {
          requestId: "fit-tool-1",
          attempt: 1,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          provider: "https://opencode.ai",
          model: "deepseek-v4.1-flash",
          purpose: "fit_batch:read_context_part:submit_fit",
          inputTokens: 500,
          cachedInputTokens: 100,
          outputTokens: 50,
          reasoningTokens: 20,
          outcome: "completed",
        },
        {},
      );
      expect(fitToolRecord.purpose).toBe("fit_batch");
      expect(createAiUsageStore(store).record(fitToolRecord)).toBe(true);

      const applyToolRecord = buildAiUsageRecordFromEvent(
        {
          requestId: "apply-tool-1",
          attempt: 1,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          provider: "https://opencode.ai",
          model: "deepseek-v4.1-flash",
          purpose: "apply:fill_fields:click:read_page",
          inputTokens: 800,
          cachedInputTokens: 400,
          outputTokens: 80,
          reasoningTokens: 40,
          outcome: "completed",
        },
        {},
      );
      expect(applyToolRecord.purpose).toBe("apply");
      expect(createAiUsageStore(store).record(applyToolRecord)).toBe(true);

      const afterToolRecords = createAiUsageStore(store).summary();
      expect(
        afterToolRecords.byStage.find((s) => s.stage === "fit")?.calls,
      ).toBe(2);
      expect(
        afterToolRecords.byStage.find((s) => s.stage === "apply")?.calls,
      ).toBe(1);
      expect(
        afterToolRecords.byStage.find((s) => s.stage === "assistant")?.calls,
      ).toBe(1);

      // Closing the store never causes a subsequent model request to fail.
      store.close();
      await expect(
        client.chatWithTools([{ role: "user", content: "after close" }], [], {
          reasoningTask: "search",
        }),
      ).resolves.toBeTruthy();
    } finally {
      if (store.db.isOpen) store.close();
    }
  });
});
