import {
  LIVE_STATE_LIMITS,
  type LiveAskInput,
  type LiveAnswerDraft,
  type LiveAssistantEvent,
  type LiveAssistantSettings,
  type LiveAssistantSettingsPatch,
  type LiveAssistantState,
  type LiveAudioChunkInput,
  type LiveHotkeyConflict,
  type LiveImageInput,
  type LiveSendSuggestionInput,
  type LiveSuggestionPictureInput,
  type LiveSession,
  type LiveSoundReport,
  type LiveSpeaker,
  type LivePrepare,
  type LiveStartSessionInput,
  type LiveTurn,
  type LiveCoachingBridge,
  type LiveSourcesPatch,
  type LiveAnswerAction,
} from "@nestor/contracts";
import { interviewCoach } from "./prep/call-coach";
import { coaching } from "./prep/coaching-actions";
import type { LiveAssistantStore } from "@nestor/db";
import { callPipelines, callActions } from "./call-pipelines";
import { createLiveRoutes } from "./live-routes";
import {
  isoAt,
  servicesFor,
  type LiveAssistantDeps,
  type LiveServices,
} from "./live-services";
import {
  createSessionReview,
  type SessionReview,
} from "./review/session-review";
import {
  createSessionController,
  type SessionController,
} from "./session/session-controller";
import { createInterviewPrep } from "./prep/call-prep";
import { createMeetingSummaries } from "./review/meeting-summaries";

import type { ScreenshotFrom } from "./answering/screenshot-action";
import { applySettingsPatch } from "./settings/apply-settings-patch";

/** The Live Assistant core: one call at a time, every change sent as an event. */
export interface LiveAssistant
  extends SessionReview, Pick<LiveCoachingBridge, "practice" | "draftEmail"> {
  readonly markPart: (
    input: Parameters<LiveCoachingBridge["markPart"]>[0],
  ) => void;
  readonly compactContext: () => void;
  /** Changes what the running call's next answers know. */
  readonly setSources: (patch: LiveSourcesPatch) => void;
  readonly editSpeaker: (
    input: Parameters<LiveCoachingBridge["editSpeaker"]>[0],
  ) => void;
  readonly saveFollowUp: LiveAssistantStore["interviews"]["saveFollowUp"];
  readonly progress: LiveAssistantStore["interviews"]["progress"];
  readonly reflect: LiveAssistantStore["interviews"]["reflect"];
  readonly answerAction: (input: LiveAnswerAction) => Promise<LiveTurn | null>;
  readonly suggestionPicture: (input: LiveSuggestionPictureInput) => void;
  readonly meetingChanged: () => void;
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
  readonly updateDraft: (draft: LiveAnswerDraft) => void;
  readonly prepare: (input: LivePrepare) => Promise<void>;
  readonly startSession: (input: LiveStartSessionInput) => LiveSession;
  readonly endSession: (finishCapture?: () => Promise<void>) => Promise<void>;
  readonly togglePause: () => void;
  readonly receiveAudio: (chunk: LiveAudioChunkInput) => void;
  readonly reportSound: (input: LiveSoundReport) => void;
  readonly retrySound: (speaker: LiveSpeaker) => void;
  readonly ask: (input: LiveAskInput) => Promise<LiveTurn>;
  /** Null when it was stopped, or nothing was left to ask by the time their words were read. */
  readonly answerNow: () => Promise<LiveTurn | null>;
  /** Sends one suggestion, or the newest when none is named. */
  readonly sendSuggestion: (
    input?: LiveSendSuggestionInput,
  ) => Promise<LiveTurn | null>;
  /** The newest answer on its way. A question nothing was written for waits on its card again. */
  readonly stopAnswers: () => void;
  /** Dismisses one suggestion, or the newest when none is named. */
  readonly dismissSuggestion: (id?: string) => void;
  /** The window in front, the connected meeting, or once its full tab whatever the crop setting. */
  readonly screenshotAndAnswer: (
    question: string,
    from?: ScreenshotFrom,
  ) => Promise<LiveTurn | null>;
  readonly turnImages: (turnId: string) => readonly LiveImageInput[];
  readonly shutdown: () => void;
}

function openStore({ store, emit, clock }: LiveServices) {
  store.interruptOpenSessions(isoAt(clock()));
  store.watchSaving((lasts) => {
    const message = lasts
      ? "Nestor can’t save this call right now, because its file is in use or the disk is full. It keeps everything and tries again."
      : null;
    emit({ type: "problem", message });
    // Review shows what was missing.
    if (!lasts) emit({ type: "history" });
  });
}

function readTail(
  store: LiveAssistantStore,
  open: LiveSession | null,
  written: (turn: LiveTurn) => LiveTurn,
) {
  if (!open) return { lines: [], turns: [] };
  const { lines, turns } = store.readTail(open.id, LIVE_STATE_LIMITS);
  return { lines, turns: turns.map(written) };
}

export function createLiveAssistant(deps: LiveAssistantDeps): LiveAssistant {
  const listeners = new Set<(event: LiveAssistantEvent) => void>();
  let settings = deps.store.readSettings();
  let hotkeyConflicts: readonly LiveHotkeyConflict[] = [];
  const services = servicesFor(deps, listeners, () => settings);
  openStore(services);
  const routes = createLiveRoutes(deps.routes, services, () => session);
  let draft: LiveAnswerDraft | null = null;
  const { resolveJob } = deps;
  const prep = createInterviewPrep(services, routes, resolveJob);
  const source = { resolveJob, prep };
  const session = createSessionController(services, routes, source);
  const summaries = createMeetingSummaries(services, routes);
  const coach = interviewCoach(services, routes, resolveJob);
  const pipelines = callPipelines(services, session, routes);
  const status = () => ({ ...routes.status(), hotkeyConflicts });
  const emitStatus = () => services.emit({ type: "status", status: status() });
  const stopCall = (status: "ended" | "interrupted") => {
    draft = null;
    pipelines.stop();
    prep.clear();
    return session.end(status);
  };
  const openSessionId = () => session.current()?.id ?? null;
  const reviewed = { openSessionId, linkOpen: session.link, resolveJob };
  return {
    ...coaching({ services, session, coach, summaries, pipelines }),
    ...createSessionReview(services, reviewed, summaries),
    updateDraft(next) {
      if (next.sessionId !== session.current()?.id) return;
      draft = next;
      services.emit({ type: "draft", draft });
    },
    prepare: (input) => prep.prepare(input, session),
    getState: () => ({
      draft,
      ...pipelines.snapshot(),
      answerContext: session.context.current(),
      browsing: prep.browsing(),
      brief: prep.current(),
      settings,
      status: status(),
      session: session.current(),
      ...readTail(deps.store, session.current(), pipelines.answers.read),
    }),
    subscribe: subscribeTo(listeners),
    updateSettings(patch) {
      const before = settings;
      const next = applySettingsPatch(settings, patch);
      deps.store.writeSettings(next);
      settings = next;
      // What the call still has to decide is decided by the new ones.
      pipelines.configure(before, patch);
      // Saving a drag must not reopen credentials or probe the speech engine.
      const popupOnly = patch.popup && Object.keys(patch).length === 1;
      if (!popupOnly) routes.rebuild(settings);
      if (affectsContext(patch))
        session.context.configure(session.current()?.turnCount ?? 0);
      services.emit({ type: "settings", settings });
      pipelines.sound.sourcesChanged(before);
      if (!popupOnly) emitStatus();
      return settings;
    },
    reportHotkeyConflicts(conflicts) {
      hotkeyConflicts = conflicts;
      emitStatus();
    },
    setSources: (patch) => session.context.setSources(patch),
    endSession: endCall(session, pipelines, () => {
      stopCall("ended");
      // Which calls, and the review beside it, are decided in one place.
      return settings.afterCall === "every" ? summaries.start : undefined;
    }),
    ...callActions(pipelines, { services, session }, deps),
    shutdown() {
      stopCall("interrupted");
      coach.cancel();
      summaries.shutdown();
      listeners.clear();
      deps.store.close();
    },
  };
}

function endCall(
  session: SessionController,
  pipelines: ReturnType<typeof callPipelines>,
  stop: () => ((id: string) => void) | undefined,
): LiveAssistant["endSession"] {
  return async (finishCapture) => {
    const id = session.current()?.id;
    if (!id) return;
    session.context.compaction?.pause(true);
    try {
      await pipelines.audio.finish(finishCapture);
    } catch (error) {
      // The call goes on.
      session.context.compaction?.pause(session.current()?.status !== "active");
      throw error;
    }
    if (session.current()?.id === id) stop()?.(id);
  };
}

function affectsContext(patch: LiveAssistantSettingsPatch) {
  return patch.answer || patch.ownSpeech !== undefined;
}

function subscribeTo(
  listeners: Set<(event: LiveAssistantEvent) => void>,
): LiveAssistant["subscribe"] {
  return (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
}
