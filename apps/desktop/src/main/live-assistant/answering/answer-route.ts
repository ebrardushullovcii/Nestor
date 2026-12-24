import { cliProxyRoute } from "./cli-proxy-route";
import { connectedCompanies } from "./model-choices";
import { modelConnection } from "./model-connection";
import {
  createLiveAnswerModel,
  createLocalCliAnswerModel,
  type LiveAnswerModel,
} from "@nestor/ai-providers";
import {
  getAiProviderPreset,
  LIVE_NO_AI,
  LIVE_NO_MODEL,
  type LiveModelSettings,
} from "@nestor/contracts";
import type { LiveRoute } from "@nestor/live-assistant";
import { resolveAiProviderCredential } from "../../services/ai-provider-control";

/** Live Assistant's own model and effort, connected as `modelConnection` decides. */
export function buildAnswerRoute(
  answer: LiveModelSettings,
): LiveRoute<LiveAnswerModel> {
  if (import.meta.env.DEV && process.env.NESTOR_LIVE_LOCAL_CLI)
    return localOverride(process.env.NESTOR_LIVE_LOCAL_CLI);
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
      // Without a key no company counts as chosen, so none is named.
      detail: connectedCompanies().length ? LIVE_NO_MODEL : LIVE_NO_AI,
    };
  return {
    ok: true,
    label,
    access: [answer.providerId, baseUrl, apiKey].join(" "),
    value: createLiveAnswerModel({
      apiKey,
      baseUrl,
      ...(answer.providerId === "custom"
        ? {}
        : { provider: getAiProviderPreset(answer.providerId).label }),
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
