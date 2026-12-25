import type { AiApiMode, AiProviderPresetId } from "@nestor/contracts";

/**
 * Model facts from models.dev, the open catalog OpenCode reads, and Nestor's
 * only source for them: which models each provider serves, who makes each,
 * where and in which format each is called, how many input tokens each
 * accepts and whether the provider still serves it. The app ships a snapshot
 * and checks for a newer catalog while it runs; a bare model id is enough to
 * size a custom endpoint's model.
 */
export interface CatalogModel {
  readonly id: string;
  readonly name: string;
  readonly maker: ModelMaker;
  readonly family?: string;
  /** YYYY-MM-DD. */
  readonly released?: string;
  /** Deprecated models are no longer served; they stay here so a saved choice still resolves. */
  readonly status?: "beta" | "deprecated";
  /** Input tokens the model accepts on this provider. */
  readonly context: number;
  readonly apiMode: AiApiMode;
  /** The model's own address on this provider, when the catalog names one. */
  readonly baseUrl?: string;
  /** Thinks before answering, so a reasoning effort applies. */
  readonly reasoning?: true;
  /** Most tokens it writes in one reply, thinking included. */
  readonly output?: number;
  /** Reads no pictures. */
  readonly textOnly?: true;
}

export interface ModelCatalog {
  readonly fetchedAt: string;
  readonly providers: Partial<
    Record<AiProviderPresetId, readonly CatalogModel[]>
  >;
  /** The window most providers list for a bare model id. */
  readonly byId: Readonly<Record<string, number>>;
}

export const MODELS_DEV_URL = "https://models.dev/api.json";

/** The model makers the app offers, in the order it shows them. */
export const MODEL_MAKERS = [
  { name: "Claude", match: /^claude/u },
  { name: "OpenAI", match: /^(gpt|o[1-9]|codex)/u },
  { name: "Gemini", match: /^(gemini|gemma)/u },
  { name: "DeepSeek", match: /^deepseek/u },
  { name: "Muse", match: /^muse/u },
  { name: "Qwen", match: /^qwen/u },
  { name: "Kimi", match: /^kimi/u },
  { name: "GLM", match: /^glm/u },
  { name: "Grok", match: /^grok/u },
] as const;
export type ModelMaker = (typeof MODEL_MAKERS)[number]["name"];

/** Our presets → models.dev provider ids; `apiMode` when we call it differently. */
const SOURCES: Partial<
  Record<AiProviderPresetId, { id: string; apiMode?: AiApiMode }>
> = {
  opencode_go: { id: "opencode-go" },
  opencode_zen: { id: "opencode" },
  meta_ai: { id: "meta" },
  openrouter: { id: "openrouter" },
  deepseek: { id: "deepseek" },
  openai: { id: "openai" },
  anthropic: { id: "anthropic" },
  // Google's OpenAI-compatible endpoint; gateways serve Gemini only in Google's own format.
  google: { id: "google", apiMode: "chat_completions" },
};

/** Built for something other than answering in text. */
const SPECIAL =
  /deep-research|customtools|search|realtime|audio|tts|transcribe|image|embed|computer-use|healthcare/u;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 200
    ? value
    : undefined;
const bare = (model: string) => model.slice(model.lastIndexOf("/") + 1);
const tokens = (value: unknown) =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 1_000 &&
  value <= 100_000_000
    ? value
    : undefined;

function httpsUrl(value: unknown) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url?.protocol === "https:" && !url.username && !url.password
    ? url.href.replace(/\/+$/u, "")
    : undefined;
}

/** The smaller of the input and total limits, as OpenCode budgets prompts. */
function inputTokens(model: Raw) {
  const limit = isObject(model.limit) ? model.limit : {};
  const known = [tokens(limit.input), tokens(limit.context)].filter(
    (value): value is number => value !== undefined,
  );
  return known.length ? Math.min(...known) : undefined;
}

function answersInText(model: Raw) {
  const type = model.type;
  const output = isObject(model.modalities) ? model.modalities.output : null;
  return (
    (type === undefined || type === null || type === "chat") &&
    model.status !== "alpha" &&
    Array.isArray(output) &&
    output.includes("text")
  );
}

function readsNoPictures(model: Raw) {
  const input = isObject(model.modalities) ? model.modalities.input : null;
  return Array.isArray(input) && !input.includes("image");
}

/** The request format the SDK package and shape imply; null when we have no client for it. */
function apiModeOf(npm: unknown, shape: unknown): AiApiMode | null {
  if (typeof npm === "string" && /google|vertex|bedrock|azure/u.test(npm))
    return null;
  if (shape === "completions") return "chat_completions";
  if (shape === "responses" || npm === "@ai-sdk/openai") return "responses";
  if (npm === "@ai-sdk/anthropic") return "messages";
  return "chat_completions";
}

/** Who makes a model, from its id; undefined for makers the app does not offer. */
export function modelMaker(id: string): ModelMaker | undefined {
  const name = bare(id).toLowerCase().replace(/^~/u, "");
  return MODEL_MAKERS.find((maker) => maker.match.test(name))?.name;
}

function entry(key: string, value: Raw, source: Raw, forced?: AiApiMode) {
  const id = text(value.id) ?? text(key);
  const maker = id ? modelMaker(id) : undefined;
  const context = inputTokens(value);
  const route = isObject(value.provider) ? value.provider : {};
  const apiMode = forced ?? apiModeOf(route.npm ?? source.npm, route.shape);
  if (!id || !maker || !context || !apiMode || SPECIAL.test(id)) return null;
  const model: CatalogModel = {
    id,
    name: text(value.name) ?? id,
    maker,
    context,
    apiMode,
  };
  const family = text(value.family);
  const released = text(value.release_date);
  const status = (["beta", "deprecated"] as const).find(
    (known) => known === value.status,
  );
  const baseUrl = forced ? undefined : httpsUrl(route.api);
  const output = tokens(isObject(value.limit) ? value.limit.output : undefined);
  return {
    ...model,
    ...(family && { family }),
    ...(released && { released }),
    ...(status && { status }),
    ...(baseUrl && { baseUrl }),
    ...(value.reasoning === true && { reasoning: true as const }),
    ...(output && { output }),
    ...(readsNoPictures(value) && { textOnly: true as const }),
  };
}

/** Newest first within each maker. */
function providerModels(source: Raw, forced?: AiApiMode): CatalogModel[] {
  const models = isObject(source.models) ? source.models : {};
  const list: CatalogModel[] = [];
  for (const [key, value] of Object.entries(models)) {
    if (!isObject(value) || !answersInText(value)) continue;
    const model = entry(key, value, source, forced);
    if (model) list.push(model);
  }
  const order = (item: CatalogModel) =>
    MODEL_MAKERS.findIndex((maker) => maker.name === item.maker);
  return list.sort(
    (a, b) =>
      order(a) - order(b) ||
      (b.released ?? "").localeCompare(a.released ?? "") ||
      a.name.localeCompare(b.name),
  );
}

function mostCommon(counts: Map<number, number>) {
  let best = 0;
  let seen = 0;
  for (const [value, times] of counts)
    if (times > seen || (times === seen && value < best)) {
      best = value;
      seen = times;
    }
  return best;
}

function windowsById(raw: Raw) {
  const counts = new Map<string, Map<number, number>>();
  for (const source of Object.values(raw)) {
    if (!isObject(source) || !isObject(source.models)) continue;
    for (const [key, value] of Object.entries(source.models)) {
      if (!isObject(value) || !answersInText(value)) continue;
      const context = inputTokens(value);
      const id = text(key) && bare(key);
      if (!context || !id) continue;
      const seen = counts.get(id) ?? new Map<number, number>();
      seen.set(context, (seen.get(context) ?? 0) + 1);
      counts.set(id, seen);
    }
  }
  const byId: Record<string, number> = {};
  const sorted = [...counts].sort(([a], [b]) => a.localeCompare(b));
  for (const [id, seen] of sorted) byId[id] = mostCommon(seen);
  return byId;
}

/** Reads models.dev's api.json, keeping only what Nestor uses; refuses a catalog that looks broken. */
export function readModelsDev(raw: unknown, fetchedAt: string): ModelCatalog {
  if (!isObject(raw) || Object.keys(raw).length < 100)
    throw new Error("The model catalog lists too few providers.");
  const providers: Partial<Record<AiProviderPresetId, CatalogModel[]>> = {};
  for (const [preset, source] of Object.entries(SOURCES)) {
    const listed = raw[source.id];
    if (isObject(listed))
      providers[preset as AiProviderPresetId] = providerModels(
        listed,
        source.apiMode,
      );
  }
  return { fetchedAt, providers, byId: windowsById(raw) };
}

/** A sharply smaller catalog is more likely a broken download than a real change. */
export function catalogShrank(next: ModelCatalog, previous: ModelCatalog) {
  const count = (catalog: ModelCatalog) =>
    Object.values(catalog.providers).flat().length;
  return count(next) < count(previous) / 2;
}

export function catalogModel(
  catalog: ModelCatalog,
  providerId: AiProviderPresetId | null,
  model: string,
) {
  return providerId
    ? catalog.providers[providerId]?.find((entry) => entry.id === model)
    : undefined;
}

/** It is known to read no pictures: on this provider, or else wherever the same model is listed. */
export function catalogTextOnly(
  catalog: ModelCatalog,
  providerId: AiProviderPresetId | null,
  model: string,
): boolean {
  const own = catalogModel(catalog, providerId, model);
  const listed = own
    ? [own]
    : Object.values(catalog.providers)
        .flat()
        .filter((entry) => bare(entry.id) === bare(model));
  return listed.length > 0 && listed.every((entry) => entry.textOnly);
}

/** Input tokens for a model on a provider, or for the same model anywhere. */
export function catalogContextWindow(
  catalog: ModelCatalog,
  providerId: AiProviderPresetId | null,
  model: string,
): number | undefined {
  return (
    catalogModel(catalog, providerId, model)?.context ??
    catalog.byId[bare(model)]
  );
}
