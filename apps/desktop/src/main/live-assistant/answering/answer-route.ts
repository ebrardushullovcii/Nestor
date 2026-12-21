import { cliProxyRoute } from "./cli-proxy-route";
import { modelConnection } from "./model-connection";
import {
  createLiveAnswerModel,
  createLocalCliAnswerModel,
  type LiveAnswerModel,
} from "@nestor/ai-providers";
import { getAiProviderPreset, type LiveModelSettings } from "@nestor/contracts";
import type { LiveRoute } from "@nestor/live-assistant";
import { resolveAiProviderCredential } from "../../services/ai-provider-control";

/** Live Assistant's own model and effort, connected as `modelConnection` decides. */
export function buildAnswerRoute(
  answer: LiveModelSettings,
): LiveRoute<LiveAnswerModel> {
  if (import.meta.env.DEV && process.env.NESTOR_LIVE_LOCAL_CLI)
    return localOverride(process.env.NESTOR_LIVE_LOCAL_CLI);
  const preset = getAiProviderPreset(answer.providerId);
  const label = `${answer.model} (${answer.reasoningEffort})`;
  const connection = modelConnection(answer);
  const { endpoint, apiMode } = connection;
  if (answer.providerId === "custom" && !endpoint)
    return {
      ok: false,
      label,
      detail:
        "Set the custom provider URL in Job Finder settings › AI behavior before using this model.",
    };
  const { baseUrl, apiKey } = resolveAiProviderCredential(
    answer.providerId,
    endpoint,
  );
  if (!apiKey)
    return {
      ok: false,
      label,
      detail: `No API key is saved for ${preset.label}. Add one in Live Assistant settings › AI model.`,
    };
  return {
    ok: true,
    label,
    value: createLiveAnswerModel({
      apiKey,
      baseUrl,
      model: answer.model,
      apiMode,
      reasoningEffort: answer.reasoningEffort,
      contextWindowTokens: connection.contextWindowTokens,
      maxOutputTokens: connection.maxOutputTokens,
      reasoning: connection.reasoning,
    }),
  };
}

function localOverride(tool: string): LiveRoute<LiveAnswerModel> {
  if (tool === "cliproxy") return cliProxyRoute(process.env);
  if (tool !== "codex" && tool !== "claude")
    return {
      ok: false,
      label: "Local CLI",
      detail: "Choose codex, claude or cliproxy for the local CLI override.",
    };
  const value = createLocalCliAnswerModel(tool);
  return { ok: true, label: "Local CLI · " + value.model, value };
}
