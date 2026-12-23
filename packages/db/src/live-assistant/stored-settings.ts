import {
  LiveAssistantSettingsSchema,
  type LiveAssistantSettings,
} from "@nestor/contracts";

export function storedSettings(
  value: string | undefined,
): LiveAssistantSettings {
  const raw = value === undefined ? {} : sectionsOf(value);
  const settings = LiveAssistantSettingsSchema.parse(
    raw ? readable(raw) : LOST,
  );
  // Older installs shared the summary route. Keep an opted-in call on its
  // existing provider. An explicit null always means inherit Chat.
  const { autoCompact, answer } = settings;
  if (autoCompact && answer.summary && !hasCompactionSetting(raw?.answer))
    answer.compaction = { ...answer.summary };
  return settings;
}

/**
 * What sends speech and pictures out by itself starts as off when nobody can
 * read any more what the person chose.
 */
const LOST = {
  questions: { screenQuestions: false, checkUnclear: "offer" },
};

function sectionsOf(value: string): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(value);
    return raw && typeof raw === "object" ? { ...raw } : null;
  } catch {
    return null;
  }
}

/** Only an unreadable section starts over. */
function readable(raw: Record<string, unknown>) {
  const { error } = LiveAssistantSettingsSchema.safeParse(raw);
  if (!error) return raw;
  const broken = new Set(error.issues.map(({ path }) => path[0]));
  const kept = Object.entries(raw).filter(([key]) => !broken.has(key));
  return {
    ...Object.fromEntries(kept),
    ...(broken.has("questions") ? LOST : {}),
  };
}

const hasCompactionSetting = (answer: unknown) =>
  !!answer && typeof answer === "object" && "compaction" in answer;
