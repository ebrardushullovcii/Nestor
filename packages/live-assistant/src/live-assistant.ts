import {
  LIVE_STATE_LIMITS,
  LiveAskInputSchema,
  LiveSendSuggestionInputSchema,
  LiveStartSessionInputSchema,
  type LiveAskInput,
  type LiveAssistantEvent,
  type LiveAssistantSettings,
  type LiveAssistantSettingsPatch,
  type LiveAssistantState,
  type LiveAudioChunkInput,
  type LiveHotkeyConflict,
  type LiveImageInput,
  type LiveSendSuggestionInput,
  type LiveSession,
  type LivePrepare,
  type LiveStartSessionInput,
  type LiveTurn,
} from "@nestor/contracts";
import type { LiveAssistantStore } from "@nestor/db";
import {
  createAnswerPipeline,
  type AnswerPipeline,
} from "./answering/answer-pipeline";
import { createQuestionFlow } from "./answering/question-flow";
import { createSuggestions } from "./answering/suggestions";
import { createLiveRoutes, type LiveRouteFactories } from "./live-routes";
import { isoAt, servicesFor, type LiveServices } from "./live-services";
import {
  createSessionReview,
  type SessionReview,
} from "./review/session-review";
import {
  createSessionController,
  type SessionController,
} from "./session/session-controller";
import { createInterviewPrep } from "./session/call-prep";
import { createMeetingSummaries } from "./review/meeting-summaries";
import { createCallAudio } from "./transcription/call-audio";
import { applySettingsPatch } from "./settings/apply-settings-patch";

interface LiveAssistantDeps {
  readonly store: LiveAssistantStore;
  readonly resolveJob?: Parameters<typeof createSessionController>[1];
  readonly routes: LiveRouteFactories;
  readonly captureScreen: () => Promise<LiveImageInput>;
  readonly clock?: (() => number) | undefined;
  readonly newId?: (() => string) | undefined;
}

/** The Live Assistant core: one call at a time, every change sent as an event. */
export interface LiveAssistant extends SessionReview {
  readonly getState: () => LiveAssistantState;
  readonly subscribe: (
    listener: (event: LiveAssistantEvent) => void,
  ) => () => void;
  readonly updateSettings: (
    patch: LiveAssistantSettingsPatch,
  ) => LiveAssistantSettings;
  readonly reportHotkeyConflicts: (
    conflicts: readonly LiveHotkeyConflict[],
  ) => void;
  readonly prepare: (input: LivePrepare) => Promise<void>;
  readonly startSession: (input: LiveStartSessionInput) => LiveSession;
  readonly endSession: (finishCapture?: () => Promise<void>) => Promise<void>;
  readonly togglePause: () => void;
  readonly receiveAudio: (chunk: LiveAudioChunkInput) => void;
  readonly ask: (input: LiveAskInput) => Promise<LiveTurn>;
  readonly answerNow: () => Promise<LiveTurn>;
  /** Sends one suggestion, or the newest when none is named. */
  readonly sendSuggestion: (
    input?: LiveSendSuggestionInput,
  ) => Promise<LiveTurn>;
  /** Dismisses one suggestion, or the newest when none is named. */
  readonly dismissSuggestion: (id?: string) => void;
  readonly screenshotAndAnswer: (question: string) => Promise<LiveTurn>;
  readonly shutdown: () => void;
}

const readTail = (store: LiveAssistantStore, open: LiveSession | null) =>
  open ? store.readTail(open.id, LIVE_STATE_LIMITS) : { lines: [], turns: [] };

function screenshotAction(
  session: SessionController,
  answers: AnswerPipeline,
  capture: LiveAssistantDeps["captureScreen"],
): LiveAssistant["screenshotAndAnswer"] {
  return async (question) => {
    if (!session.current()) throw new Error("Start a call first.");
    const epoch = session.epoch();
    const image = await capture();
    if (epoch !== session.epoch())
      throw new Error("The call changed during capture.");
    return answers.ask({ trigger: "screenshot", question, images: [image] });
  };
}

function audioChanged(old: LiveAssistantSettings, next: LiveAssistantSettings) {
  return (
    old.questions.waitForPauseMs !== next.questions.waitForPauseMs ||
    JSON.stringify(old.capture) !== JSON.stringify(next.capture) ||
    JSON.stringify(old.transcription) !== JSON.stringify(next.transcription)
  );
}

function callPipelines(
  services: LiveServices,
  session: SessionController,
  routes: ReturnType<typeof createLiveRoutes>,
) {
  const answers = createAnswerPipeline(services, {
    session,
    model: routes.model,
    unavailable: (task) =>
      routes.status(task).answer.detail ?? "Answers are not set up.",
  });
  const suggestions = createSuggestions(services);
  const flow = createQuestionFlow(services, { answers, suggestions });
  const audio = createCallAudio(services, {
    session,
    routes,
    onUtterance: flow.finished,
  });

  return { answers, suggestions, flow, audio };
}

function callActions(
  { answers, flow, audio }: ReturnType<typeof callPipelines>,
  session: SessionController,
  capture: LiveAssistantDeps["captureScreen"],
) {
  return {
    receiveAudio: audio.receive,
    ask: (input) =>
      answers.ask({ trigger: "typed", ...LiveAskInputSchema.parse(input) }),
    answerNow: () => flow.answerNow(audio.takeOpen()),
    sendSuggestion: (input) =>
      flow.send(input ? LiveSendSuggestionInputSchema.parse(input) : {}),
    dismissSuggestion: flow.dismiss,
    screenshotAndAnswer: screenshotAction(session, answers, capture),
  } satisfies Partial<LiveAssistant>;
}

export function createLiveAssistant(deps: LiveAssistantDeps): LiveAssistant {
  const listeners = new Set<(event: LiveAssistantEvent) => void>();
  let settings = deps.store.readSettings();
  let hotkeyConflicts: readonly LiveHotkeyConflict[] = [];
  const services = servicesFor(deps, listeners, () => settings);
  deps.store.interruptOpenSessions(isoAt(services.clock()));
  const routes = createLiveRoutes(deps.routes, settings);
  const prep = createInterviewPrep(services, routes, deps.resolveJob);
  const session = createSessionController(services, deps.resolveJob, prep);
  const summaries = createMeetingSummaries(services, routes);
  const pipelines = callPipelines(services, session, routes);
  const { answers, suggestions, flow, audio } = pipelines;
  const status = () => ({ ...routes.status(), hotkeyConflicts });
  const stopCall = () => {
    audio.stop();
    answers.cancel();
    flow.reset();
    prep.bind();
    return session.end();
  };

  const openSessionId = () => session.current()?.id ?? null;
  const review = { openSessionId, resolveJob: deps.resolveJob };
  return {
    ...createSessionReview(services, review, summaries),
    prepare: (input) => prep.prepare(input, session),
    getState: () => ({
      brief: prep.current(),
      settings,
      status: status(),
      session: session.current(),
      ...readTail(deps.store, session.current()),
      suggestions: suggestions.list(),
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    updateSettings(patch) {
      const next = applySettingsPatch(settings, patch);
      deps.store.writeSettings(next);
      const changedMode = next.questions.mode !== settings.questions.mode;
      if (audioChanged(settings, next)) audio.stop();
      settings = next;
      if (changedMode) suggestions.clear();
      // Saving a drag must not reopen credentials or probe the speech engine.
      const popupOnly = patch.popup && Object.keys(patch).length === 1;
      if (!popupOnly) routes.rebuild(settings);
      services.emit({ type: "settings", settings });
      if (!popupOnly) services.emit({ type: "status", status: status() });
      return settings;
    },
    reportHotkeyConflicts(conflicts) {
      hotkeyConflicts = conflicts;
      services.emit({ type: "status", status: status() });
    },
    startSession: (input) =>
      session.start(LiveStartSessionInputSchema.parse(input)),
    async endSession(finishCapture) {
      const id = session.current()?.id;
      if (!id) return;
      await audio.finish(finishCapture);
      if (session.current()?.id !== id) return;
      stopCall();
      if (settings.autoSummary) summaries.start(id);
    },
    togglePause: () => {
      audio.stop();
      session.setPaused(session.current()?.status === "active");
    },
    ...callActions(pipelines, session, deps.captureScreen),
    shutdown() {
      stopCall();
      summaries.shutdown();
      listeners.clear();
      deps.store.close();
    },
  };
}
