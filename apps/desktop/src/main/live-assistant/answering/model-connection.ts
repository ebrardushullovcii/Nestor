import {
  catalogModel,
  catalogTextOnly,
  liveContextWindow,
} from "@nestor/ai-providers";
import {
  getAiProviderPreset,
  inferAiProviderPresetFromBaseUrl,
  type LiveModelSettings,
} from "@nestor/contracts";
import { getAiProviderControlState } from "../../services/ai-provider-control";
import { modelCatalog } from "../../services/model-catalog";

/** The custom endpoint saved in Job Finder settings › AI behavior, or set for development. */
export function customEndpoint(): string | null {
  const { settings } = getAiProviderControlState();
  if (settings.providerId === "custom" && settings.baseUrl)
    return settings.baseUrl;
  const url = process.env.NESTOR_AI_BASE_URL?.trim();
  return url && inferAiProviderPresetFromBaseUrl(url) === "custom" ? url : null;
}

function presetApiMode(answer: LiveModelSettings) {
  const preset = getAiProviderPreset(answer.providerId);
  return (
    preset.suggestedModels.find((item) => item.id === answer.model)?.apiMode ??
    preset.defaultApiMode
  );
}

/**
 * Where and how to call a model, as OpenCode decides it: a choice saved by
 * hand wins, then the catalog's own address and format for that model on
 * that provider, then the provider's defaults.
 */
export function modelConnection(answer: LiveModelSettings) {
  const catalog = modelCatalog();
  const listed = catalogModel(catalog, answer.providerId, answer.model);
  const endpoint =
    answer.providerId === "custom"
      ? (answer.baseUrl ?? customEndpoint())
      : (answer.baseUrl ?? listed?.baseUrl ?? null);
  return {
    endpoint,
    apiMode: answer.apiMode ?? listed?.apiMode ?? presetApiMode(answer),
    contextWindowTokens: liveContextWindow(
      catalog,
      answer.providerId,
      answer.model,
    ),
    maxOutputTokens: listed?.output,
    reasoning: listed?.reasoning,
    textOnly: catalogTextOnly(catalog, answer.providerId, answer.model),
  };
}
