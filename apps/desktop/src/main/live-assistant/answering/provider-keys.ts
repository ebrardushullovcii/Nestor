import {
  AI_PROVIDER_PRESETS,
  AiProviderPresetIdSchema,
  getAiProviderPreset,
  LiveConnectProviderSchema,
  LiveLocalModelSchema,
  type AiProviderPresetId,
  type LiveProviderStatus,
} from "@nestor/contracts";
import { shell } from "electron";
import {
  clearAiProviderApiKey,
  getAiProviderControlState,
  saveAiProviderApiKey,
} from "../../services/ai-provider-control";
import { modelCatalog } from "../../services/model-catalog";
import type { LiveAssistant } from "@nestor/live-assistant";
import { chooseProxyModel } from "./cli-proxy-route";
import { liveModelChoices } from "./model-choices";

/** A custom endpoint also needs its address, so it is set up in Job Finder settings › AI behavior. */
const LISTED = AI_PROVIDER_PRESETS.filter((preset) => preset.id !== "custom");

function liveProviders(): LiveProviderStatus[] {
  const { keys } = getAiProviderControlState();
  const catalog = modelCatalog();
  return LISTED.map((preset) => {
    const key = keys.find((item) => item.providerId === preset.id);
    return {
      providerId: preset.id,
      label: preset.label,
      connected: Boolean(key && key.source !== "none"),
      maskedKey: key?.maskedKey ?? null,
      fromEnvironment: key?.source === "env",
      models:
        catalog.providers[preset.id]?.filter(
          (model) => model.status !== "deprecated",
        ).length ?? 0,
    };
  });
}

/**
 * Asks the provider's own model list whether it accepts the key. Only a clear
 * refusal stops the save; a slow or missing list does not.
 */
async function refusal(providerId: AiProviderPresetId, apiKey: string) {
  const preset = getAiProviderPreset(providerId);
  const base = preset.defaultBaseUrl.replace(/\/+$/u, "");
  const headers: Record<string, string> =
    preset.defaultApiMode === "messages"
      ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
      : { Authorization: `Bearer ${apiKey}` };
  const response = await fetch(`${base}/models`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  return response?.status === 401 || response?.status === 403
    ? `${preset.label} did not accept this key. Check it and try again.`
    : null;
}

async function connect(input: unknown) {
  const { providerId, apiKey } = LiveConnectProviderSchema.parse(input);
  const id = AiProviderPresetIdSchema.parse(providerId);
  const refused = await refusal(id, apiKey);
  if (refused) throw new Error(refused);
  saveAiProviderApiKey({ providerId: id, apiKey });
  return liveProviders();
}

function disconnect(input: unknown) {
  clearAiProviderApiKey({ providerId: AiProviderPresetIdSchema.parse(input) });
  return liveProviders();
}

/** The address comes from the preset, never from the window that asked. */
async function openKeyPage(input: unknown) {
  const preset = getAiProviderPreset(AiProviderPresetIdSchema.parse(input));
  const url = preset.apiKeyUrl ?? preset.billingUrl;
  if (url) await shell.openExternal(url);
}

/** The Providers list's IPC handlers; keys never travel back to a window. */
/** The models you can pick and the providers whose keys unlock them. */
export const providerRoutes = {
  listModels: () => liveModelChoices(),
  listProviders: () => liveProviders(),
  chooseLocalModel: (
    { core }: { core: Pick<LiveAssistant, "updateSettings"> },
    input: unknown,
  ) => {
    chooseProxyModel(LiveLocalModelSchema.parse(input));
    // An empty update rebuilds the routes and saves nothing new.
    core.updateSettings({});
  },
  connectProvider: (_host: unknown, input: unknown) => connect(input),
  disconnectProvider: (_host: unknown, input: unknown) => disconnect(input),
  openProviderKeyPage: (_host: unknown, input: unknown) => openKeyPage(input),
};
