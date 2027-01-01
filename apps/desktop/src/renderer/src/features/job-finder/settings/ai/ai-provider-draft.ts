import {
  getAiProviderPreset,
  type AiApiMode,
  type AiProviderControlState,
  type AiProviderPresetId,
  type AiReasoningEffort,
  type AiStageOverrides,
} from "@nestor/contracts";

export interface AiProviderDraft {
  providerId: AiProviderPresetId;
  baseUrl: string;
  apiMode: AiApiMode;
  model: string;
  reasoningEffort: AiReasoningEffort;
  stageOverrides: AiStageOverrides;
}

export function normalizeStageOverrides(
  overrides: AiStageOverrides,
): AiStageOverrides {
  const entries = Object.entries(overrides)
    .filter(([, entry]) =>
      Boolean(
        entry &&
        (entry.providerId ||
          entry.baseUrl?.trim() ||
          entry.apiMode ||
          entry.model?.trim() ||
          entry.reasoningEffort),
      ),
    )
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([stage, entry]) => [
      stage,
      {
        providerId: entry?.providerId ?? null,
        baseUrl: entry?.baseUrl?.trim() || null,
        apiMode: entry?.apiMode ?? null,
        model: entry?.model?.trim() || null,
        reasoningEffort: entry?.reasoningEffort ?? null,
      },
    ]);
  return Object.fromEntries(entries) as AiStageOverrides;
}

export function areDraftsEqual(
  left: AiProviderDraft,
  right: AiProviderDraft,
): boolean {
  return (
    left.providerId === right.providerId &&
    left.baseUrl.trim() === right.baseUrl.trim() &&
    left.apiMode === right.apiMode &&
    left.model.trim() === right.model.trim() &&
    left.reasoningEffort === right.reasoningEffort &&
    JSON.stringify(normalizeStageOverrides(left.stageOverrides)) ===
      JSON.stringify(normalizeStageOverrides(right.stageOverrides))
  );
}

export function seedDraftFromState(
  state: AiProviderControlState,
): AiProviderDraft {
  const active = state.settings.configuredInApp
    ? state.settings
    : state.effective;
  return {
    providerId: active.providerId,
    baseUrl:
      active.baseUrl ??
      getAiProviderPreset(active.providerId).defaultBaseUrl ??
      "",
    apiMode: active.apiMode,
    model: active.model,
    reasoningEffort: active.reasoningEffort,
    stageOverrides: state.settings.stageOverrides,
  };
}
