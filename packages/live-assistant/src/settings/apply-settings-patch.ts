import {
  type LiveAssistantSettings,
  type LiveAssistantSettingsPatch,
  LiveAssistantSettingsPatchSchema,
  LiveAssistantSettingsSchema,
} from "@nestor/contracts";

function defined<T extends object>(value: T | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(value ?? {}).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

const isSection = (value: unknown): value is object =>
  !!value && typeof value === "object";

/** Merges each given section field by field; the result is validated whole. */
export function applySettingsPatch(
  current: LiveAssistantSettings,
  patch: LiveAssistantSettingsPatch,
): LiveAssistantSettings {
  const next: Record<string, unknown> =
    LiveAssistantSettingsPatchSchema.parse(patch);
  const merged = Object.entries(current).map(([key, value]) => {
    const change = next[key];
    if (change === undefined) return [key, value];
    if (value === null || typeof value !== "object" || !isSection(change))
      return [key, change];
    return [key, { ...value, ...defined(change) }];
  });
  return LiveAssistantSettingsSchema.parse(Object.fromEntries(merged));
}

export function audioChange(
  old: LiveAssistantSettings,
  next: LiveAssistantSettings,
) {
  const { microphone, microphoneId, ...previous } = old.capture;
  const { microphone: enabled, microphoneId: id, ...current } = next.capture;
  if (JSON.stringify(previous) !== JSON.stringify(current)) return "all";
  return microphone !== enabled || microphoneId !== id ? "microphone" : "none";
}

/** What the next answers of a call know depends on it. */
export function affectsContext(patch: LiveAssistantSettingsPatch) {
  return patch.answer || patch.developer || patch.ownSpeech !== undefined;
}
