import type { ApplicationAutomationMode } from "@nestor/contracts";
import { existsSync } from "node:fs";
import path from "node:path";

import { BrowserWindow } from "electron";
import { describeAssistantModelRouteFromEnvironment } from "@nestor/ai-providers/assistant-model-route";
import { modelCatalog } from "../model-catalog";
import { AssistantEventSchema, type AssistantEvent } from "@nestor/contracts";
import {
  createAssistantRepository,
  type AssistantRepository,
} from "@nestor/db";
import {
  AssistantSessionHost,
  createAssistantModelHandle,
  createScriptedAssistantModelHandle,
  decideUnderGrants,
  type AssistantModelHandle,
  type AssistantModelResolution,
} from "@nestor/job-finder/assistant-host";

import { getJobFinderUserDataDirectory } from "../job-finder/paths";
import { isDesktopTestApiEnabled } from "../job-finder/test-api";
import { onJobFinderChange } from "../job-finder/changes";
import { getJobStore } from "../job-store";
import { resolveDesktopAssistantEnv } from "../ai-provider-control";
import { createAssistantWorkspaceCommands } from "./workspace-commands";
import { createAssistantHostPorts } from "./assistant-ports";

/**
 * The assistant session host lives in the main process for the life of the
 * app (ADR 0037), with its own store beside the workspace database.
 */

export const ASSISTANT_EVENT_CHANNEL = "job-finder:assistant:event";

let hostPromise: Promise<AssistantSessionHost> | null = null;
let repository: AssistantRepository | null = null;
let unsubscribeWorkspaceUpdates: (() => void) | null = null;

/** A stored application can only narrow the person's current sidebar instruction. */
export async function assistantApplicationMode(input: {
  conversationId: string;
  jobId: number;
  mode: ApplicationAutomationMode;
}): Promise<ApplicationAutomationMode | null> {
  repository ??= createAssistantRepository({
    filePath: path.join(getJobFinderUserDataDirectory(), "assistant.sqlite"),
  });
  const [decision] = decideUnderGrants({
    grants: await repository.listGrants(input.conversationId),
    jobIds: [String(input.jobId)],
    action: "prepare",
    savedMode: input.mode,
  });
  if (!decision?.allowed || !decision.mode) return null;
  const strength = {
    prepare_only: 0,
    confirm_before_submit: 1,
    autonomous_submit: 2,
  } as const;
  return strength[decision.mode] < strength[input.mode]
    ? decision.mode
    : input.mode;
}

function isEnabled(value: string | undefined): boolean {
  return value === "1" || value === "true";
}

export function resolveAssistantModel(
  env: NodeJS.ProcessEnv = process.env,
): AssistantModelResolution {
  // Test builds without live AI get the deterministic stand-in, the same
  // rule the rest of Job Finder follows (see create-workspace-service).
  if (
    isDesktopTestApiEnabled(env) &&
    !isEnabled(env.NESTOR_TEST_API_USE_LIVE_AI)
  ) {
    const delay = Number.parseInt(env.NESTOR_TEST_ASSISTANT_DELAY_MS ?? "", 10);
    return {
      kind: "ready",
      handle: createScriptedAssistantModelHandle(
        Number.isFinite(delay) && delay > 0 ? { delayMs: delay } : {},
      ),
    };
  }
  // Keep the status and deferred client on the same settings for this turn.
  const effectiveEnv = { ...resolveDesktopAssistantEnv(env) };
  const summary = describeAssistantModelRouteFromEnvironment(
    effectiveEnv,
    modelCatalog(),
  );
  if (!summary.available) {
    return { kind: "unavailable", detail: summary.detail };
  }
  let liveHandlePromise: Promise<AssistantModelHandle> | null = null;
  const loadLiveHandle = (): Promise<AssistantModelHandle> => {
    liveHandlePromise ??= import("@nestor/ai-providers")
      .then(({ resolveAssistantModelRouteFromEnvironment }) => {
        const resolved =
          resolveAssistantModelRouteFromEnvironment(effectiveEnv);
        if (!resolved.available) {
          throw new Error(resolved.detail);
        }
        return createAssistantModelHandle(resolved.route, resolved.fallback);
      })
      .catch((error) => {
        liveHandlePromise = null;
        throw error;
      });
    return liveHandlePromise;
  };
  return {
    kind: "ready",
    handle: {
      name: summary.route.model,
      scripted: false,
      capabilities: {
        contextWindowTokens: summary.route.capabilities.contextWindowTokens,
        reservedOutputTokens: summary.route.capabilities.reservedOutputTokens,
        images: summary.route.capabilities.images,
      },
      createModel(conversationId) {
        let model: ReturnType<AssistantModelHandle["createModel"]> | undefined;
        return {
          async chatWithTools(messages, tools, options) {
            const live = await loadLiveHandle();
            model ??= live.createModel(conversationId);
            return model.chatWithTools(messages, tools, options);
          },
        };
      },
      async summarize(conversationId, prompt) {
        const live = await loadLiveHandle();
        return live.summarize ? live.summarize(conversationId, prompt) : "";
      },
    },
  };
}

function publish(event: AssistantEvent): void {
  // Checked here, since the preload passes events through.
  const checked = AssistantEventSchema.safeParse(event);
  if (!checked.success) return;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(ASSISTANT_EVENT_CHANNEL, checked.data);
    }
  }
}

function browserHost(env: NodeJS.ProcessEnv): "embedded" | "external" {
  const testApi = isDesktopTestApiEnabled(env);
  return env.NESTOR_BROWSER_HOST !== "external" &&
    (!testApi || env.NESTOR_BROWSER_HOST === "embedded")
    ? "embedded"
    : "external";
}

export function getAssistantHost(): Promise<AssistantSessionHost> {
  hostPromise ??= (async () => {
    const service = createAssistantWorkspaceCommands();
    repository ??= createAssistantRepository({
      filePath: path.join(getJobFinderUserDataDirectory(), "assistant.sqlite"),
    });
    const host = new AssistantSessionHost({
      repository,
      service,
      ports: createAssistantHostPorts({
        browserHost: browserHost(process.env),
      }),
      resolveModel: () => resolveAssistantModel(process.env),
      publish,
      stallAfterMs: 25_000,
    });
    unsubscribeWorkspaceUpdates?.();
    const stopProfileChanges = onJobFinderChange(() =>
      host.notifyWorkspaceChanged(),
    );
    const stopStoreChanges = getJobStore().onChange(() =>
      host.notifyWorkspaceChanged(),
    );
    unsubscribeWorkspaceUpdates = () => {
      stopProfileChanges();
      stopStoreChanges();
    };
    await host.recover().catch((error: unknown) => {
      console.warn("[assistant] Recovery after restart failed", error);
    });
    return host;
  })();
  const created = hostPromise;
  void created.catch(() => {
    if (hostPromise === created) hostPromise = null;
  });
  return created;
}

export async function shutdownAssistantHost(): Promise<void> {
  const current = hostPromise;
  hostPromise = null;
  unsubscribeWorkspaceUpdates?.();
  unsubscribeWorkspaceUpdates = null;
  if (current) {
    const host = await current.catch(() => null);
    await host?.shutdown().catch(() => undefined);
  }
  await repository?.close().catch(() => undefined);
  repository = null;
}

/** Workspace reset clears the assistant's store too. */
export async function resetAssistantStore(): Promise<void> {
  const current = hostPromise;
  hostPromise = null;
  if (current) {
    const host = await current.catch(() => null);
    await host?.shutdown().catch(() => undefined);
  }
  if (!repository) {
    const filePath = path.join(
      getJobFinderUserDataDirectory(),
      "assistant.sqlite",
    );
    // Nothing was ever stored: nothing to clear.
    if (!existsSync(filePath)) return;
    repository = createAssistantRepository({ filePath });
  }
  const conversations = await repository.listConversations();
  await repository.reset();
  const at = new Date().toISOString();
  for (const conversation of conversations) {
    publish({
      conversationId: conversation.id,
      turnId: null,
      sequence: 0,
      at,
      payload: { type: "conversation_deleted" },
    });
  }
}
