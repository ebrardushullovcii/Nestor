import type { LiveAnswerModel } from "@nestor/ai-providers";
import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
  LiveModelSettings,
  LiveModelTask,
} from "@nestor/contracts";
import type {
  LiveAnswerChoice,
  LiveRoute,
  LiveRouteFactories,
  LiveRoutes,
  LiveServices,
} from "./ports";
import type { SessionController } from "./session/session-controller";
import { isoAt } from "./timing";

function describe<T>(route: LiveRoute<T>) {
  return {
    ready: route.ok,
    ...(route.ok &&
    route.value &&
    typeof route.value === "object" &&
    "audioInput" in route.value &&
    route.value.audioInput === true
      ? { audioInput: true }
      : {}),
    label: route.label,
    detail: route.ok ? null : route.detail,
    ...(route.ok && route.refused ? { refused: true } : {}),
    ...(route.local ? { local: route.local } : {}),
  };
}

type Call = () => Pick<SessionController, "current" | "epoch">;

/**
 * Everything a call asks goes through here. The AI library sends a failed
 * request again by itself: not while a Pause lasts that came after it.
 */
function untilPause(model: LiveAnswerModel, call: Call): LiveAnswerModel {
  const { current, epoch } = call();
  // From when it is asked for, so also for the shorter request that follows.
  const began = epoch();
  const goesOn = () => epoch() === began || current()?.status === "active";
  return {
    ...model,
    answer: ({ again = () => true, ...request }) =>
      model.answer({ ...request, again: () => goesOn() && again() }),
  };
}

function answerRoutes(
  factories: LiveRouteFactories,
  settings: LiveAssistantSettings,
) {
  const { answer, developer } = settings;
  const build = (
    model: LiveModelSettings,
    stage: LiveAnswerChoice["stage"],
    task?: LiveAnswerChoice["task"],
  ) => factories.answer({ model, stage, developer, ...(task ? { task } : {}) });
  const chat = build(answer, "live");
  const afterCall =
    developer.afterCall === developer.live ? chat : build(answer, "afterCall");
  const overrides: NonNullable<LiveAssistantStatus["overrides"]> = {};
  const route = (task: Exclude<LiveModelTask, "chat">) => {
    const later = task === "summary";
    const selected = answer[task];
    const result =
      selected || developer[task]
        ? build(selected ?? answer, later ? "afterCall" : "live", task)
        : later
          ? afterCall
          : chat;
    if (result !== chat) overrides[task] = describe(result);
    return result;
  };
  const models = {
    chat,
    technical: route("technical"),
    vision: route("vision"),
    compaction: route("compaction"),
    summary: route("summary"),
    practice: afterCall,
  };
  return { models, overrides };
}

const accessOf = ({ models }: ReturnType<typeof answerRoutes>) =>
  Object.values(models)
    .map((route) => (route.ok ? route.access : ""))
    .join("\n");

export function createLiveRoutes(
  factories: LiveRouteFactories,
  { settings, clock }: Pick<LiveServices, "settings" | "clock">,
  call: Call,
): LiveRoutes {
  let engine = factories.transcription(settings());
  let answers = answerRoutes(factories, settings());
  let changedAt: string | undefined;
  return {
    engine: () => (engine.ok ? engine.value : null),
    model: (task = "chat", audioFor) => {
      const model = answers.models[task];
      if (!model.ok) return null;
      const selected = untilPause(model.value, call);
      // A separate screenshot connection has no permission to receive voice.
      if (!audioFor || audioFor === task) return selected;
      const consent = answers.models[audioFor];
      return consent.ok &&
        consent.value.audioInput &&
        consent.access === model.access
        ? selected
        : { ...selected, audioInput: false };
    },
    status: (task = "chat") => ({
      transcription: describe(engine),
      answer: describe(answers.models[task]),
      practice: describe(answers.models.practice),
      overrides: answers.overrides,
      ...(changedAt ? { aiChangedAt: changedAt } : {}),
    }),
    rebuild(next) {
      engine = factories.transcription(next);
      const prior = answers.models;
      const before = accessOf(answers);
      answers = answerRoutes(factories, next);
      if (accessOf(answers) !== before) changedAt = isoAt(clock());
      // Routine catalog refreshes during a call must preserve consent.
      return (["chat", "technical", "vision"] as const).some((task) => {
        const was = prior[task],
          now = answers.models[task];
        if (!was.ok || !now.ok) return was.ok !== now.ok;
        return (
          was.access !== now.access ||
          was.value.model !== now.value.model ||
          was.value.audioInput !== now.value.audioInput
        );
      });
    },
  };
}
