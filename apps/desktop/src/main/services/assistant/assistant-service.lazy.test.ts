import {
  createAiProviderSettingsStore,
  openJobStore,
} from "@nestor/db/job-store";
import { describeAssistantModelRouteFromEnvironment } from "@nestor/ai-providers/assistant-model-route";
import { expect, it, vi } from "vitest";
import { getJobStore } from "../job-store";
import { resolveAssistantModel } from "./assistant-service";

vi.mock("../job-store", () => ({ getJobStore: vi.fn() }));
vi.mock("electron", () => ({ app: {}, safeStorage: {} }));
vi.mock("../../setup/user-data-directory", () => ({
  resolveDesktopUserDataDirectory: () => ":memory:",
}));
vi.mock("../ai-credentials-vault", () => ({
  AiCredentialsVault: class {
    readKey() {
      return null;
    }
    getMetadata() {
      return { hasSavedKey: false, maskedKey: null };
    }
  },
}));

const provider = vi.hoisted(() => ({
  loaded: vi.fn(),
  resolved: vi.fn(),
  chat: vi.fn(() => Promise.resolve({ content: "Ready." })),
}));
vi.mock("@nestor/ai-providers", () => {
  provider.loaded();
  return {
    resolveAssistantModelRouteFromEnvironment(env: NodeJS.ProcessEnv) {
      const summary = describeAssistantModelRouteFromEnvironment(env);
      if (!summary.available) return summary;
      provider.resolved(
        summary.route.model,
        summary.route.apiMode,
        summary.route.reasoningEffort,
      );
      return {
        ...summary,
        route: { ...summary.route, client: { chatWithTools: provider.chat } },
      };
    },
  };
});

it("loads the provider on first use with the saved assistant route for that turn", async () => {
  const store = openJobStore(":memory:");
  vi.mocked(getJobStore).mockReturnValue(store);
  try {
    const env = { NESTOR_AI_API_KEY: "test-key" };
    expect(resolveAssistantModel({}).kind).toBe("unavailable");
    expect(resolveAssistantModel(env)).toMatchObject({
      kind: "ready",
      handle: { name: "muse-ember-1.1-free" },
    });
    createAiProviderSettingsStore(store).update({
      configuredInApp: true,
      providerId: "opencode_go",
      stageOverrides: {
        assistant: {
          model: "deepseek-v4.1-flash",
          apiMode: "chat_completions",
          reasoningEffort: "medium",
        },
      },
    });
    const resolution = resolveAssistantModel(env);
    if (resolution.kind !== "ready") throw new Error(resolution.detail);
    expect(resolution.handle.name).toBe("deepseek-v4.1-flash");
    const model = resolution.handle.createModel("test-conversation");
    expect(provider.loaded).not.toHaveBeenCalled();
    await model.chatWithTools([], []);
    expect(provider.loaded).toHaveBeenCalledTimes(1);
    expect(provider.resolved).toHaveBeenCalledWith(
      "deepseek-v4.1-flash",
      "chat_completions",
      "medium",
    );
    expect(provider.chat).toHaveBeenCalledWith([], [], {
      conversationKey: "assistant:test-conversation",
    });
    expect(
      await resolution.handle.summarize?.("test-conversation", "Summary"),
    ).toBe("Ready.");
    expect(provider.chat).toHaveBeenCalledTimes(2);
    expect(provider.resolved).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
  }
});
