import {
  catalogTextOnly,
  createLiveAnswerModel,
  liveContextWindow,
  type LiveAnswerModel,
} from "@nestor/ai-providers";
import type {
  LiveDeveloperRoute,
  LiveProxyConnection,
} from "@nestor/contracts";
import type { LiveRoute } from "@nestor/live-assistant";
import { app, safeStorage } from "electron";
import path from "node:path";
import { AiCredentialsVault } from "../../services/ai-credentials-vault";
import { modelCatalog } from "../../services/model-catalog";
import { resolveDesktopUserDataDirectory } from "../../setup/user-data-directory";
import { localEndpoint } from "./local-endpoint";

const DEFAULT_URL = "http://127.0.0.1:8317/v1";
// The proxy's list gives only names, so models that draw go by theirs.
const DRAWS =
  /(?:^|[-_.])(?:images?|imagen|imagine|dall-e|banana|veo|sora)(?=$|[-_.\d])/i;

/** Encrypted like the provider keys, in a file of its own: theirs holds one per provider. */
const vault = () =>
  new AiCredentialsVault(
    path.join(
      resolveDesktopUserDataDirectory(app),
      "live-assistant-proxy-key.json",
    ),
    safeStorage,
  );
const readKey = () =>
  vault().readKey("custom") ??
  process.env.NESTOR_LIVE_CLIPROXY_KEY?.trim() ??
  "";

/** Saved in the app, else from the environment. The provider's key never goes here. */
function connection(saved: string | null) {
  const address =
    saved ?? (process.env.NESTOR_LIVE_CLIPROXY_URL?.trim() || DEFAULT_URL);
  return { baseUrl: localEndpoint(address), apiKey: readKey() };
}

const WRONG_ADDRESS = `Enter an address on this computer that ends in /v1, such as ${DEFAULT_URL}.`;

export function proxyRoute(
  local: LiveDeveloperRoute,
  saved: string | null,
): LiveRoute<LiveAnswerModel> {
  const label = "Proxy · " + local.model;
  const { baseUrl, apiKey } = connection(saved);
  const missing = !baseUrl
    ? WRONG_ADDRESS
    : !apiKey
      ? "The proxy needs its key."
      : !local.model && "Choose a model for the proxy.";
  if (!baseUrl || missing)
    return { ok: false, label, local, detail: missing || WRONG_ADDRESS };
  return {
    ok: true,
    label,
    local,
    access: ["proxy", baseUrl, apiKey].join(" "),
    value: createLiveAnswerModel({
      model: local.model,
      reasoningEffort: local.reasoningEffort,
      apiKey,
      baseUrl,
      provider: "The proxy",
      apiMode: "chat_completions",
      contextWindowTokens: liveContextWindow(
        modelCatalog(),
        "custom",
        local.model,
      ),
      textOnly: catalogTextOnly(modelCatalog(), "custom", local.model),
      fetchImpl: (input, init) => fetch(input, { ...init, redirect: "error" }),
    }),
  };
}

/** Its address and models, or the one thing to do. */
export async function readProxy(saved: string | null) {
  const { baseUrl, apiKey } = connection(saved);
  const hasKey = !!apiKey;
  const not = (detail: string) => ({ ready: false, detail, hasKey, ids: [] });
  if (!baseUrl) return not(WRONG_ADDRESS);
  if (!hasKey) return not("Add its address and key.");
  const response = await fetch(baseUrl + "/models", {
    headers: { Authorization: `Bearer ${apiKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (!response) return not(`Nothing answers at ${baseUrl}. Start the proxy.`);
  if (response.status === 401 || response.status === 403)
    return not("It refused the key. Enter another one.");
  const body = (await response.json().catch(() => null)) as {
    data?: { id?: unknown }[];
  } | null;
  if (!response.ok || !Array.isArray(body?.data))
    return not(`${baseUrl} didn’t list any models. Check the address.`);
  const ids = body.data
    .map((item) => item.id)
    .filter(
      (id): id is string =>
        typeof id === "string" && id.length <= 200 && !DRAWS.test(id),
    );
  return { ready: true, detail: baseUrl, hasKey, ids };
}

/** Keeps the key where the provider keys are kept, and returns the address to save. */
export function saveProxy({ url, key }: LiveProxyConnection) {
  const address = localEndpoint(url);
  if (!address) throw new Error(WRONG_ADDRESS);
  if (!key && !readKey()) throw new Error("Enter the proxy’s key.");
  if (key) vault().saveKey("custom", key);
  return address;
}
