import { net } from "electron";
import { developerRoute } from "./developer-connections";
import { connectedCompanies } from "./model-choices";
import { isRefused, watchKey } from "./key-refusals";
import { customEndpoint, modelConnection } from "./model-connection";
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

/**
 * Asks the AI through Chromium's network, which keeps a connection open for
 * minutes; Node's own fetch closes it after four seconds, so nearly every
 * question paid for a new one. When a kept connection turns out to be dead
 * before anything came back, as after sleep, Chromium sends the request once
 * more on a new one. After the first byte it never does, so no answer comes twice.
 */
const providerFetch: typeof fetch = async (input, init) => {
  try {
    const url = input instanceof URL ? input.href : input;
    // No cookies: the key is all a provider should know the app by.
    return await net.fetch(url, { ...init, credentials: "omit" });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    // As Node words it, which the AI library reads to try again.
    throw new TypeError("fetch failed", { cause: error });
  }
};

function missingConnection() {
  const custom = customEndpoint();
  return (custom && resolveAiProviderCredential("custom", custom).apiKey) ||
    connectedCompanies().length
    ? LIVE_NO_MODEL
    : LIVE_NO_AI;
}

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
        "Set the custom provider URL under Settings › AI behavior in Job Finder before using this model.",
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
      detail: missingConnection(),
    };
  const model = createLiveAnswerModel({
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
  });
  return {
    ok: true,
    label,
    access: [answer.providerId, baseUrl, apiKey].join(" "),
    refused: isRefused(answer.providerId, apiKey),
    value: watchKey(model, answer.providerId, apiKey),
  };
}
