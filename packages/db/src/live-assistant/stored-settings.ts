import {
  LiveAssistantSettingsSchema,
  type LiveAssistantSettings,
  type LiveEarlierSpeech,
} from "@nestor/contracts";

type Fields = Record<string, unknown>;

export function storedSettings(
  value: string | undefined,
): LiveAssistantSettings {
  if (value === undefined) return LiveAssistantSettingsSchema.parse({});
  const raw = fieldsOf(parsed(value));
  const lost = unreadable(raw ?? {});
  const kept = Object.entries(raw ?? {}).filter(([key]) => !lost.has(key));
  const settings = LiveAssistantSettingsSchema.parse(Object.fromEntries(kept));
  keepSummaryRoute(settings, raw?.answer);
  // What sends pictures and speech out by itself starts as off when nobody can
  // read any more what the person chose.
  if (!raw || lost.has("questions")) settings.questions.screenQuestions = false;
  const checked = !lost.has("questions") && checkedUnclear(raw?.questions);
  keepAutoSummary(settings, raw ?? {});
  return { ...settings, ownSpeech: raw ? ownSpeech(raw, checked) : false };
}

/** The earlier switch was for every call. It started off, so off chose nothing. */
function keepAutoSummary(settings: LiveAssistantSettings, raw: Fields) {
  if (raw.autoSummary === true && !("afterCall" in raw))
    settings.afterCall = "every";
}

/**
 * Older installs shared the summary route. Keep a call on its existing
 * provider. An explicit null always means inherit Chat.
 */
function keepSummaryRoute({ answer }: LiveAssistantSettings, saved: unknown) {
  if (answer.summary && !("compaction" in (fieldsOf(saved) ?? {})))
    answer.compaction = { ...answer.summary };
}

/**
 * The file keeps one choice per kind of call and, while it is off, the one for
 * unclear questions. An older Nestor reads the same file, so nothing starts
 * being sent by going back to one, and nothing nobody agreed to yet.
 */
export function savedSettings(settings: LiveAssistantSettings): string {
  const { ownSpeech: own, questions, ...rest } = settings;
  const { checkUnclear, ...speechContext } =
    typeof own === "object"
      ? own
      : { interviews: own, general: own, checkUnclear: true };
  if (!rest.acknowledgedAt) speechContext.interviews = false;
  return JSON.stringify({
    ...rest,
    autoSummary: rest.afterCall === "every",
    speechContext,
    questions: checkUnclear ? questions : { ...questions, checkUnclear: "off" },
  });
}

/** One answer for every call, or what they had chosen before there was one. */
function ownSpeech(
  raw: Fields,
  checkUnclear: boolean,
): boolean | LiveEarlierSpeech {
  const { speechContext = {} } = raw;
  const chosen = fieldsOf(speechContext);
  const interviews = chosen?.interviews === true;
  const general = !!chosen && chosen.general !== false;
  // Before the first call they are told what is sent. Interviews were off for everyone.
  if (!raw.acknowledgedAt) return general;
  return interviews === general && checkUnclear
    ? general
    : { interviews, general, checkUnclear };
}

function checkedUnclear(saved: unknown) {
  const questions = fieldsOf(saved) ?? {};
  if ("checkUnclear" in questions) return questions.checkUnclear === "on";
  // Before on-screen questions shared the one mode, the check was "smart".
  const older = "visuals" in questions && !("screenQuestions" in questions);
  return !older || !!questions.smart;
}

function parsed(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const fieldsOf = (value: unknown): Fields | null =>
  value && typeof value === "object" ? { ...value } : null;

/** Only these sections start over. */
const unreadable = (raw: Fields) =>
  new Set(
    LiveAssistantSettingsSchema.safeParse(raw).error?.issues.map(({ path }) =>
      String(path[0]),
    ),
  );
