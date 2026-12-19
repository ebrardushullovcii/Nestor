import {
  createLiveAnswerModel,
  type LiveAnswerModel,
} from "@nestor/ai-providers";
import type { LiveRoute } from "@nestor/live-assistant";

// The dev-only override must never forward the product provider's credentials.
export function cliProxyRoute(
  env: NodeJS.ProcessEnv,
): LiveRoute<LiveAnswerModel> {
  const apiKey = env.NESTOR_LIVE_CLIPROXY_KEY?.trim();
  const model = env.NESTOR_LIVE_CLIPROXY_MODEL?.trim();
  const label = "Local CLI · CLIProxyAPI";
  const url = URL.parse(
    env.NESTOR_LIVE_CLIPROXY_URL?.trim() || "http://127.0.0.1:8317/v1",
  );
  if (!url || !isLocalEndpoint(url)) {
    return {
      ok: false,
      label,
      detail:
        "Set NESTOR_LIVE_CLIPROXY_URL to a local HTTP or HTTPS base URL ending in /v1.",
    };
  }
  if (!apiKey || !model) {
    return {
      ok: false,
      label,
      detail:
        "Set NESTOR_LIVE_CLIPROXY_KEY and NESTOR_LIVE_CLIPROXY_MODEL before starting Nestor.",
    };
  }
  return {
    ok: true,
    label: label + " · " + model,
    value: createLiveAnswerModel({
      model,
      apiKey,
      baseUrl: url.href,
      apiMode: "chat_completions",
      reasoningEffort: "low",
      fetchImpl: (input, init) => fetch(input, { ...init, redirect: "error" }),
    }),
  };
}

function isLocalEndpoint(url: URL) {
  return (
    ["http:", "https:"].includes(url.protocol) &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    /[/]v1[/]?$/.test(url.pathname)
  );
}
