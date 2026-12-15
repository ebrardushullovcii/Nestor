import {
  createLiveAnswerModel,
  type LiveAnswerModel,
} from "@nestor/ai-providers";
import {
  inferAiProviderPresetFromBaseUrl,
  getAiProviderPreset,
  type LiveModelSettings,
} from "@nestor/contracts";
import type { LiveRoute } from "@nestor/live-assistant";
import {
  getAiProviderControlState,
  resolveAiProviderCredential,
} from "../services/ai-provider-control";

function customEndpoint() {
  const { settings } = getAiProviderControlState();
  if (settings.providerId === "custom" && settings.baseUrl)
    return settings.baseUrl;
  const url = process.env.NESTOR_AI_BASE_URL?.trim();
  return url && inferAiProviderPresetFromBaseUrl(url) === "custom" ? url : null;
}

/** Live Assistant's own model, effort and endpoint; custom providers can reuse the saved URL. */
export function buildAnswerRoute(
  answer: LiveModelSettings,
): LiveRoute<LiveAnswerModel> {
  const preset = getAiProviderPreset(answer.providerId);
  const label = `${answer.model} (${answer.reasoningEffort})`;
  const endpoint =
    answer.providerId === "custom"
      ? (answer.baseUrl ?? customEndpoint())
      : answer.baseUrl;
  if (answer.providerId === "custom" && !endpoint)
    return {
      ok: false,
      label,
      detail:
        "Set the custom provider URL in Settings → AI before using this model.",
    };
  const { baseUrl, apiKey } = resolveAiProviderCredential(
    answer.providerId,
    endpoint,
  );
  if (!apiKey)
    return {
      ok: false,
      label,
      detail: `No API key is saved for ${preset.label}. Add one in Settings → AI.`,
    };
  const apiMode =
    answer.apiMode ??
    preset.suggestedModels.find((item) => item.id === answer.model)?.apiMode ??
    preset.defaultApiMode;
  return {
    ok: true,
    label,
    value: createLiveAnswerModel({
      apiKey,
      baseUrl,
      model: answer.model,
      apiMode,
      reasoningEffort: answer.reasoningEffort,
    }),
  };
}
