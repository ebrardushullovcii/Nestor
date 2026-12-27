import {
  liveContextWindow,
  MODEL_MAKERS,
  modelMaker,
  type ModelCatalog,
} from "@nestor/ai-providers";
import {
  AI_PROVIDER_PRESETS,
  getAiProviderPreset,
  type AiProviderPresetDefinition,
  type LiveDeveloperSettings,
  type LiveModelChoice,
} from "@nestor/contracts";
import { resolveAiProviderCredential } from "../../services/ai-provider-control";
import { modelCatalog } from "../../services/model-catalog";
import { developerModels } from "./developer-connections";
import { customEndpoint } from "./model-connection";

const CUSTOM_LIST_MS = 5 * 60_000;
let customList: {
  url: string;
  apiKey: string;
  at: number;
  ids: string[];
} | null = null;

function catalogChoices(
  catalog: ModelCatalog,
  preset: AiProviderPresetDefinition,
): LiveModelChoice[] {
  return (catalog.providers[preset.id] ?? []).map((item) => ({
    providerId: preset.id,
    provider: preset.label,
    model: item.id,
    label: item.name,
    maker: item.maker,
    family: item.family ?? null,
    released: item.released ?? null,
    status: item.status ?? null,
    contextWindowTokens: item.context,
    reasoning: item.reasoning ?? false,
  }));
}

/** A custom endpoint lists its own models at `/models`; sizes come from the catalog by id. */
async function customIds(url: string, apiKey: string) {
  if (
    customList?.url === url &&
    customList.apiKey === apiKey &&
    Date.now() - customList.at < CUSTOM_LIST_MS
  )
    return customList.ids;
  const response = await fetch(`${url.replace(/\/+$/u, "")}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(5_000),
  });
  // A refusal can come with JSON too, and isn't an empty list to keep.
  if (!response.ok) throw new Error(`No model list (${response.status}).`);
  const body = (await response.json()) as { data?: { id?: unknown }[] };
  const ids = (body.data ?? [])
    .map((item) => item.id)
    .filter((id): id is string => typeof id === "string" && id.length <= 200)
    .slice(0, 500);
  customList = { url, apiKey, at: Date.now(), ids };
  return ids;
}

async function customChoices(catalog: ModelCatalog) {
  const endpoint = customEndpoint();
  if (!endpoint) return [];
  const { apiKey } = resolveAiProviderCredential("custom", endpoint);
  if (!apiKey) return [];
  const ids = await customIds(endpoint, apiKey).catch(() => []);
  const provider = getAiProviderPreset("custom").label;
  return ids.map(
    (id): LiveModelChoice => ({
      providerId: "custom",
      provider,
      model: id,
      label: id,
      maker: modelMaker(id) ?? "Other",
      family: null,
      released: null,
      status: null,
      contextWindowTokens: liveContextWindow(catalog, "custom", id),
      // The endpoint's list does not say; let the person pick an effort.
      reasoning: true,
    }),
  );
}

const rank = (choice: LiveModelChoice) => {
  const at = MODEL_MAKERS.findIndex((maker) => maker.name === choice.maker);
  return at < 0 ? MODEL_MAKERS.length : at;
};

const byMaker = (choices: LiveModelChoice[]) =>
  choices.sort(
    (a, b) =>
      rank(a) - rank(b) || (b.released ?? "").localeCompare(a.released ?? ""),
  );

/** The companies with a key. */
export const connectedCompanies = () =>
  AI_PROVIDER_PRESETS.filter(
    (preset) =>
      preset.id !== "custom" &&
      resolveAiProviderCredential(preset.id, null).apiKey,
  );

/** Every model the saved keys reach, grouped by maker and newest first within each. */
export async function liveModelChoices(
  developer: LiveDeveloperSettings,
): Promise<LiveModelChoice[]> {
  const catalog = modelCatalog();
  const choices = [
    ...connectedCompanies().flatMap((preset) =>
      catalogChoices(catalog, preset),
    ),
    ...(await customChoices(catalog)),
    ...(import.meta.env.DEV ? await developerModels(developer) : []),
  ];
  return byMaker(choices);
}
