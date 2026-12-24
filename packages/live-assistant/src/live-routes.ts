import type { LiveAnswerModel } from "@nestor/ai-providers";
import { isoAt, type LiveServices } from "./live-services";
import type { SessionController } from "./session/session-controller";
import type { LaunchSpeech } from "./transcription/engine-run";
import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
  LiveDeveloperRoute,
  LiveDeveloperSettings,
  LiveModelTask,
  LiveModelSettings,
} from "@nestor/contracts";

/** A transcription engine or answer model built from settings, or why it can't be. */
export type LiveRoute<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly label: string;
      readonly local?: LiveDeveloperRoute;
      /** The company and key it asks with, only to notice another. Never leaves main. */
      readonly access?: string;
    }
  | {
      readonly ok: false;
      readonly label: string;
      readonly detail: string;
      readonly local?: LiveDeveloperRoute;
    };

/** What the recognizer has of the current phrase. */
export interface Heard {
  readonly text: string;
  /** Its average certainty, 0 to 1, when known. */
  readonly confidence?: number | undefined;
  /** started: a voice, no words yet. settled: a pause, the phrase may go on. */
  readonly phase?: "started" | "settled" | undefined;
}

export interface StreamingEngine {
  label: string;
  launch: LaunchSpeech;
}

/** What a model is wanted for. Practice has no model of its own to choose. */
type LiveAnswerTask = LiveModelTask | "practice";

export interface LiveAnswerChoice {
  /** The one chosen under AI model for that task. */
  readonly model: LiveModelSettings;
  /** A development build can have another tool answer at each of these. */
  readonly stage: "live" | "afterCall";
  readonly developer: LiveDeveloperSettings;
}

export interface LiveRouteFactories {
  readonly transcription: (
    settings: LiveAssistantSettings,
  ) => LiveRoute<StreamingEngine>;
  readonly answer: (choice: LiveAnswerChoice) => LiveRoute<LiveAnswerModel>;
}

/** Rebuilt on configuration changes outside popup preferences; read on every chunk and question. */
export interface LiveRoutes {
  readonly engine: () => StreamingEngine | null;
  readonly model: (task?: LiveAnswerTask) => LiveAnswerModel | null;
  readonly status: (
    task?: LiveModelTask,
  ) => Omit<LiveAssistantStatus, "hotkeyConflicts">;
  readonly rebuild: (settings: LiveAssistantSettings) => void;
}

function describe<T>(route: LiveRoute<T>) {
  return {
    ready: route.ok,
    label: route.label,
    detail: route.ok ? null : route.detail,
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
  const build = (model: LiveModelSettings, stage: LiveAnswerChoice["stage"]) =>
    factories.answer({ model, stage, developer });
  const chat = build(answer, "live");
  const afterCall =
    developer.afterCall === developer.live ? chat : build(answer, "afterCall");
  const overrides: NonNullable<LiveAssistantStatus["overrides"]> = {};
  const route = (task: Exclude<LiveModelTask, "chat">) => {
    const later = task === "summary";
    const selected = answer[task];
    const result = selected
      ? build(selected, later ? "afterCall" : "live")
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
    model: (task = "chat") => {
      const model = answers.models[task];
      return model.ok ? untilPause(model.value, call) : null;
    },
    status: (task = "chat") => ({
      transcription: describe(engine),
      answer: describe(answers.models[task]),
      overrides: answers.overrides,
      ...(changedAt ? { aiChangedAt: changedAt } : {}),
    }),
    rebuild(next) {
      engine = factories.transcription(next);
      const before = accessOf(answers);
      answers = answerRoutes(factories, next);
      if (accessOf(answers) !== before) changedAt = isoAt(clock());
    },
  };
}
