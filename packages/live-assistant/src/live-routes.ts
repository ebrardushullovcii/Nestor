import type {
  LiveAnswerModel,
  LiveTranscriptionEngine,
} from "@nestor/ai-providers";
import type {
  LiveAudioChunkInput,
  LiveAssistantSettings,
  LiveAssistantStatus,
  LiveModelTask,
  LiveModelSettings,
} from "@nestor/contracts";

/** A transcription engine or answer model built from settings, or why it can't be. */
export type LiveRoute<T> =
  | { readonly ok: true; readonly value: T; readonly label: string }
  | { readonly ok: false; readonly label: string; readonly detail: string };

export interface SpeechStream {
  resetMicrophone?(): void;
  setPause?(ms: number): void;
  write(chunk: LiveAudioChunkInput): void;
  finish(): Promise<void>;
  close(): void;
}

export interface StreamingEngine {
  label: string;
  open(
    onCaption: (chunk: LiveAudioChunkInput, text: string) => void,
    onError: (message: string) => void,
  ): SpeechStream;
}

export interface LiveRouteFactories {
  readonly transcription: (
    settings: LiveAssistantSettings,
  ) => LiveRoute<LiveTranscriptionEngine | StreamingEngine>;
  readonly answer: (settings: LiveModelSettings) => LiveRoute<LiveAnswerModel>;
}

/** Rebuilt on configuration changes outside popup preferences; read on every chunk and question. */
export interface LiveRoutes {
  readonly engine: () => LiveTranscriptionEngine | StreamingEngine | null;
  readonly model: (task?: LiveModelTask) => LiveAnswerModel | null;
  readonly status: (
    task?: LiveModelTask,
  ) => Omit<LiveAssistantStatus, "hotkeyConflicts">;
  readonly rebuild: (settings: LiveAssistantSettings) => void;
}

function describe<T>(route: LiveRoute<T>) {
  return route.ok
    ? { ready: true, label: route.label, detail: null }
    : { ready: false, label: route.label, detail: route.detail };
}

function answerRoutes(
  factories: LiveRouteFactories,
  settings: LiveAssistantSettings,
) {
  const chat = factories.answer(settings.answer);
  const overrides: NonNullable<LiveAssistantStatus["overrides"]> = {};
  const route = (task: Exclude<LiveModelTask, "chat">) => {
    const selected = settings.answer[task];
    if (!selected) return chat;
    const result = factories.answer(selected);
    overrides[task] = describe(result);
    return result;
  };
  const models = {
    chat,
    technical: route("technical"),
    vision: route("vision"),
    compaction: route("compaction"),
    summary: route("summary"),
  };
  return { models, overrides };
}

export function createLiveRoutes(
  factories: LiveRouteFactories,
  settings: LiveAssistantSettings,
): LiveRoutes {
  let engine = factories.transcription(settings);
  let answers = answerRoutes(factories, settings);
  return {
    engine: () => (engine.ok ? engine.value : null),
    model: (task = "chat") => {
      const model = answers.models[task];
      return model.ok ? model.value : null;
    },
    status: (task = "chat") => ({
      transcription: describe(engine),
      answer: describe(answers.models[task]),
      overrides: answers.overrides,
    }),
    rebuild(next) {
      engine = factories.transcription(next);
      answers = answerRoutes(factories, next);
    },
  };
}
