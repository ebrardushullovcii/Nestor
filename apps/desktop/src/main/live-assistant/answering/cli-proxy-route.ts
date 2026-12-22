import {
  createLiveAnswerModel,
  liveContextWindow,
  modelMaker,
  type LiveAnswerModel,
} from "@nestor/ai-providers";
import {
  LiveLocalModelSchema,
  type LiveLocalModel,
  type LiveModelChoice,
} from "@nestor/contracts";
import type { LiveRoute } from "@nestor/live-assistant";
import { modelCatalog } from "../../services/model-catalog";

const label = "Local CLI · CLIProxyAPI";
// The proxy's list gives only names, so models that draw go by theirs.
const DRAWS =
  /(?:^|[-_.])(?:images?|imagen|imagine|dall-e|banana|veo|sora)(?=$|[-_.\d])/i;

/** Picked in the model switcher. Kept for this run, apart from saved settings. */
let chosen: LiveLocalModel | undefined;

export const proxyActive = () =>
  import.meta.env.DEV && process.env.NESTOR_LIVE_LOCAL_CLI === "cliproxy";

/** The proxy reads `model(effort)`, and that suffix beats the request's effort. */
function configured(name: string): LiveLocalModel {
  const [, model, reasoningEffort] = /^(.+)\(([^()]+)\)$/.exec(name) ?? [];
  const split = LiveLocalModelSchema.safeParse({ model, reasoningEffort });
  // Any other suffix, such as a token budget, is the proxy's to read.
  return split.success ? split.data : { model: name, reasoningEffort: "low" };
}

export function chooseProxyModel(next: LiveLocalModel) {
  if (!proxyActive()) throw new Error("The local proxy is not in use.");
  chosen = { ...next, model: next.model.replace(/\([^()]*\)$/, "") };
}

function endpoint(env: NodeJS.ProcessEnv) {
  const url = URL.parse(
    env.NESTOR_LIVE_CLIPROXY_URL?.trim() || "http://127.0.0.1:8317/v1",
  );
  return url && isLocalEndpoint(url) ? url.href.replace(/[/]$/, "") : null;
}

// The dev-only override must never forward the product provider's credentials.
export function cliProxyRoute(
  env: NodeJS.ProcessEnv,
): LiveRoute<LiveAnswerModel> {
  const apiKey = env.NESTOR_LIVE_CLIPROXY_KEY?.trim();
  const name = env.NESTOR_LIVE_CLIPROXY_MODEL?.trim();
  const baseUrl = endpoint(env);
  if (!baseUrl) {
    return {
      ok: false,
      label,
      detail:
        "Set NESTOR_LIVE_CLIPROXY_URL to a local HTTP or HTTPS base URL ending in /v1.",
    };
  }
  if (!apiKey || !name) {
    return {
      ok: false,
      label,
      detail:
        "Set NESTOR_LIVE_CLIPROXY_KEY and NESTOR_LIVE_CLIPROXY_MODEL before starting Nestor.",
    };
  }
  const local = chosen ?? configured(name);
  return {
    ok: true,
    label: `${label} · ${local.model} (${local.reasoningEffort})`,
    local,
    value: createLiveAnswerModel({
      ...local,
      apiKey,
      baseUrl,
      apiMode: "chat_completions",
      contextWindowTokens: liveContextWindow(
        modelCatalog(),
        "custom",
        local.model,
      ),
      fetchImpl: (input, init) => fetch(input, { ...init, redirect: "error" }),
    }),
  };
}

/** What the proxy serves now, for the model switcher. */
export async function proxyChoices(
  env: NodeJS.ProcessEnv,
): Promise<LiveModelChoice[]> {
  const apiKey = env.NESTOR_LIVE_CLIPROXY_KEY?.trim();
  const baseUrl = endpoint(env);
  if (!apiKey || !baseUrl) return [];
  const response = await fetch(baseUrl + "/models", {
    headers: { Authorization: `Bearer ${apiKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error("The local proxy did not list its models.");
  const body = (await response.json()) as { data?: { id?: unknown }[] };
  const catalog = modelCatalog();
  return (body.data ?? [])
    .map((item) => item.id)
    .filter(
      (id): id is string =>
        typeof id === "string" && id.length <= 200 && !DRAWS.test(id),
    )
    .map((id) => ({
      providerId: "custom",
      provider: "Local proxy",
      model: id,
      label: id,
      maker: modelMaker(id) ?? "Other",
      family: null,
      released: null,
      status: null,
      contextWindowTokens: liveContextWindow(catalog, "custom", id),
      reasoning: true,
    }));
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
