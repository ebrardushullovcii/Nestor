import { developerRoute } from "./developer-route";
import { connectedCompanies } from "./model-choices";
import { modelConnection } from "./model-connection";
import { providerFetch } from "./provider-fetch";
import {
  createLiveAnswerModel,
  type LiveAnswerModel,
} from "@nestor/ai-providers";
import {
  getAiProviderPreset,
  LIVE_NO_AI,
  LIVE_NO_MODEL,
} from "@nestor/contracts";
import type { LiveAnswerChoice, LiveRoute } from "@nestor/live-assistant";
import { resolveAiProviderCredential } from "../../services/ai-provider-control";

/** Live Assistant's own model and effort, connected as `modelConnection` decides. */
export function buildAnswerRoute(
  choice: LiveAnswerChoice,
): LiveRoute<LiveAnswerModel> {
  // Whatever its settings file holds, a build for people asks the provider.
  const developer = import.meta.env.DEV ? developerRoute(choice) : null;
  if (developer) return developer;
  const answer = choice.model;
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
      textOnly: connection.textOnly,
      fetchImpl: providerFetch,
    }),
  };
}
