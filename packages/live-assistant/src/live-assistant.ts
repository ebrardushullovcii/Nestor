import {
  LIVE_STATE_LIMITS,
  type LiveAnswerDraft,
  type LiveDraftAttachments,
  type LiveAssistantEvent,
  type LiveAssistantSettings,
  type LiveAssistantSettingsPatch,
  type LiveAssistantState,
  type LiveHotkeyReport,
  type LivePrepare,
  type LiveSession,
  type LiveTurn,
} from "@nestor/contracts";
import type { LiveAssistantStore } from "@nestor/db";
import { callPipelines } from "./call-pipelines";
import {
  callCommands,
  type CallCommands,
  sessionCommands,
  sourceCommands,
} from "./commands";
import { createLiveRoutes } from "./live-routes";
import { servicesFor, subscribeTo } from "./live-services";
import type { LiveAssistantDeps, LiveServices } from "./ports";
import { interviewCoach } from "./prep/call-coach";
import { createInterviewPrep } from "./prep/call-prep";
import { afterCall } from "./review/after-call";
import {
  createSessionReview,
  type SessionReview,
} from "./review/session-review";
import {
  createSessionController,
  type SessionController,
} from "./session/session-controller";
import {
  affectsContext,
  applySettingsPatch,
} from "./settings/apply-settings-patch";
import { isoAt } from "./timing";

/** The Live Assistant core: one call at a time, every change sent as an event. */
export interface LiveAssistant extends SessionReview, CallCommands {
  readonly plans: LiveAssistantStore["plans"];
  readonly getState: () => LiveAssistantState;
  readonly subscribe: (
    listener: (event: LiveAssistantEvent) => void,
  ) => () => void;
  readonly updateSettings: (
    patch: LiveAssistantSettingsPatch,
  ) => LiveAssistantSettings;
  readonly reportHotkeyConflicts: (report: LiveHotkeyReport) => void;
  readonly updateDraft: (draft: LiveAnswerDraft) => void;
  readonly shareAttachments: (attachments: LiveDraftAttachments) => void;
  readonly prepare: (input: LivePrepare) => Promise<void>;
  readonly endSession: (finishCapture?: () => Promise<void>) => Promise<void>;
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

function closeStore({ store, pictures }: LiveServices) {
  pictures?.close();
  store.close();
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
  let hotkeys: LiveHotkeyReport = { hotkeyConflicts: [] };
  const services = servicesFor(deps, listeners, () => settings);
  openStore(services);
  const routes = createLiveRoutes(deps.routes, services, () => session);
  const { resolveJob } = deps;
  const prep = createInterviewPrep(services, routes, resolveJob);
  const source = { resolveJob, prep };
  const session = createSessionController(services, routes, source);
  const chatBox = sharedChatBox(services, session);
  const written = afterCall(services, routes, resolveJob);
  const coach = interviewCoach(services, routes, resolveJob);
  const pipelines = callPipelines(services, session, routes);
  const status = () => ({ ...routes.status(), ...hotkeys });
  const emitStatus = () => services.emit({ type: "status", status: status() });
  const stopCall = (status: "ended" | "interrupted") => {
    chatBox.clear();
    pipelines.stop();
    prep.clear();
    return session.end(status);
  };
  return {
    ...sessionCommands({ services, session, coach, written, pipelines }),
    ...createSessionReview(services, { session, resolveJob }, written),
    ...chatBox.commands,
    prepare: (input) => prep.prepare(input, session),
    getState: () => ({
      ...chatBox.current(),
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
      // Empty updates announce a changed key, catalog, login or speech download.
      // Mode, audio source and appearance changes reuse the current routes.
      const rebuild =
        !!patch.answer || !!patch.developer || !Object.keys(patch).length;
      if (rebuild && routes.rebuild(settings)) pipelines.voice.reset();
      if (affectsContext(patch))
        session.context.configure(session.current()?.turnCount ?? 0);
      services.emit({ type: "settings", settings });
      pipelines.sound.sourcesChanged(before);
      if (rebuild) emitStatus();
      return settings;
    },
    reportHotkeyConflicts(report) {
      hotkeys = report;
      emitStatus();
    },
    ...sourceCommands(services, session, resolveJob),
    plans: deps.store.plans,
    endSession: endCall(session, pipelines, (id) => {
      stopCall("ended");
      written.ended(id);
    }),
    ...callCommands(pipelines, { services, session }, deps),
    shutdown() {
      stopCall("interrupted");
      coach.cancel();
      written.shutdown();
      listeners.clear();
      closeStore(services);
    },
  };
}

/** What waits in the chat box during a call, the same in every window. */
function sharedChatBox({ emit }: LiveServices, session: SessionController) {
  let draft: LiveAnswerDraft | null = null;
  let draftAttachments: LiveDraftAttachments | null = null;
  const inCall = (id: string) => id === session.current()?.id;
  return {
    commands: {
      updateDraft(next: LiveAnswerDraft) {
        if (!inCall(next.sessionId)) return;
        draft = next;
        emit({ type: "draft", draft });
      },
      shareAttachments(attachments: LiveDraftAttachments) {
        if (!inCall(attachments.sessionId)) return;
        draftAttachments = attachments;
        emit({ type: "draft-attachments", attachments });
      },
    },
    current: () => ({ draft, draftAttachments }),
    clear: () => void (draft = draftAttachments = null),
  };
}

function endCall(
  session: SessionController,
  pipelines: ReturnType<typeof callPipelines>,
  stop: (id: string) => void,
): LiveAssistant["endSession"] {
  return async (finishCapture) => {
    const id = session.current()?.id;
    if (!id) return;
    session.context.compaction?.pause(true);
    try {
      pipelines.voice.reset();
      await pipelines.audio.finish(finishCapture);
    } catch (error) {
      // The call goes on.
      session.context.compaction?.pause(session.current()?.status !== "active");
      throw error;
    }
    if (session.current()?.id === id) stop(id);
  };
}
