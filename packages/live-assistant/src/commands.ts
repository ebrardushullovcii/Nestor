import {
  type LiveAnswerAction,
  type LiveAskInput,
  LiveAskInputSchema,
  type LiveAudioChunkInput,
  type LiveCoachingBridge,
  LiveFollowUpSchema,
  type LiveImageInput,
  type LiveSendSuggestionInput,
  LiveSendSuggestionInputSchema,
  type LiveSession,
  type LiveSoundReport,
  type LiveSourceFacts,
  type LiveSourcesPatch,
  type LiveSpeaker,
  LiveSpeakerEditSchema,
  type LiveStartSessionInput,
  LiveStartSessionInputSchema,
  type LiveSuggestionPictureInput,
  LiveSuggestionPictureInputSchema,
  type LiveVoiceCommand,
  type LiveTurn,
} from "@nestor/contracts";
import type { LiveAssistantStore } from "@nestor/db";
import type { callPipelines } from "./call-pipelines";
import type { LiveAssistantDeps, LiveServices, ResolveJob } from "./ports";
import type { interviewCoach } from "./prep/call-coach";
import {
  type ScreenshotFrom,
  screenshotSender,
} from "./questions/send-screenshot";
import type { afterCall } from "./review/after-call";
import { sourceFacts } from "./session/call-sources";
import type { SessionController } from "./session/session-controller";

/** What a person can do with a call, besides looking back at it. */
export interface CallCommands
  extends SourceCommands, Pick<LiveCoachingBridge, "practice" | "draftEmail"> {
  readonly startSession: (input: LiveStartSessionInput) => LiveSession;
  readonly markPart: (
    input: Parameters<LiveCoachingBridge["markPart"]>[0],
  ) => void;
  readonly compactContext: () => void;
  readonly editSpeaker: (
    input: Parameters<LiveCoachingBridge["editSpeaker"]>[0],
  ) => void;
  readonly saveFollowUp: LiveAssistantStore["interviews"]["saveFollowUp"];
  readonly answerAction: (input: LiveAnswerAction) => Promise<LiveTurn | null>;
  readonly suggestionPicture: (input: LiveSuggestionPictureInput) => void;
  readonly meetingChanged: () => void;
  readonly voice: (command: LiveVoiceCommand) => void;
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
  /** Puts what they ask now on a card. */
  readonly holdQuestion: () => string | null;
  /** The window in front, the connected meeting, or once its full tab whatever the crop setting. */
  readonly screenshotAndAnswer: (
    question: string,
    from?: ScreenshotFrom,
  ) => Promise<LiveTurn | null>;
  readonly turnImages: (turnId: string) => readonly LiveImageInput[];
}

export function sessionCommands({
  services,
  session,
  coach,
  written,
  pipelines,
}: {
  services: LiveServices;
  session: SessionController;
  coach: ReturnType<typeof interviewCoach>;
  written: ReturnType<typeof afterCall>;
  pipelines: ReturnType<typeof callPipelines>;
}): Pick<
  CallCommands,
  | "startSession"
  | "practice"
  | "draftEmail"
  | "saveFollowUp"
  | "markPart"
  | "compactContext"
  | "editSpeaker"
  | "answerAction"
> {
  const { interviews } = services.store;
  return {
    startSession(input) {
      coach.cancel();
      const parsed = LiveStartSessionInputSchema.parse(input);
      const open = session.start(parsed);
      pipelines.voice.reset(parsed.questionInput);
      pipelines.sound.restart();
      return open;
    },
    practice(input) {
      if (session.current())
        throw new Error("End the call before starting practice.");
      return coach.practice(input);
    },
    async draftEmail(sessionId) {
      if (session.current())
        throw new Error("End the call before drafting an email.");
      const text = await coach.draftEmail(sessionId);
      interviews.saveFollowUp({ sessionId, text });
      services.emit({ type: "history" });
      return text;
    },
    saveFollowUp(input) {
      interviews.saveFollowUp(LiveFollowUpSchema.parse(input));
      services.emit({ type: "history" });
    },
    markPart: (input) => pipelines.parts.mark(input),
    compactContext() {
      const id = session.current()?.id;
      const { compaction } = session.context;
      if (!id || !compaction) throw new Error("Start a call first.");
      compaction.ahead(pipelines.answers.history.compactNow(id), true);
    },
    editSpeaker(input) {
      const edit = LiveSpeakerEditSchema.parse(input);
      interviews.editSpeaker(edit);
      written.speakerChanged(edit.sessionId);
      if (session.current()?.id === edit.sessionId)
        session.context.compaction?.invalidateSpeaker();
      services.emit({ type: "speaker-edit", edit });
      services.emit({ type: "history" });
    },
    answerAction: pipelines.act,
  };
}

interface SourceCommands {
  /** Changes what the running call's next answers know. */
  readonly setSources: (patch: LiveSourcesPatch) => void;
  /** What a call with this job, or without one, could use. */
  readonly sourceFacts: (jobId: number | null) => LiveSourceFacts;
}

export const sourceCommands = (
  services: LiveServices,
  session: Pick<SessionController, "context">,
  resolveJob: ResolveJob | undefined,
): SourceCommands => ({
  setSources: (patch) => session.context.setSources(patch),
  sourceFacts(jobId) {
    const job = jobId ? resolveJob?.(jobId, false).job : undefined;
    return sourceFacts(services, job, services.readCv(job?.id));
  },
});

export function callCommands(
  {
    answers,
    flow,
    audio,
    connect,
    sound,
    voice,
    suggestions,
  }: ReturnType<typeof callPipelines>,
  { services, session }: { services: LiveServices; session: SessionController },
  deps: LiveAssistantDeps,
) {
  return {
    voice: voice.command,
    suggestionPicture: (input) =>
      flow.changePicture(LiveSuggestionPictureInputSchema.parse(input)),
    meetingChanged: meetingUpdates(services, { answers, flow }),
    receiveAudio(chunk) {
      sound.hear(chunk);
      audio.receive(chunk);
    },
    reportSound: (input) => sound.report(input),
    retrySound(speaker) {
      // Also starts the speech model, when that is what stopped.
      audio.retry();
      if (speaker === "me") audio.endMicrophone();
      sound.retry(speaker);
    },
    togglePause() {
      session.setPaused(session.current()?.status === "active");
      voice.rest();
      audio.rest();
      answers.stayOffline();
      answers.retry.clear();
      flow.sourceChanged();
      sound.restart();
    },
    // Beside whatever they ask, which goes its own way.
    ask: (input) =>
      answers.ask({ trigger: "typed", ...LiveAskInputSchema.parse(input) }),
    answerNow: () => flow.answerNow(),
    sendSuggestion: (input) =>
      flow.send(input && LiveSendSuggestionInputSchema.parse(input)),
    dismissSuggestion(id) {
      // In Manual the question they see is on no card.
      const manual = services.settings().questions.mode === "manual";
      flow.dismiss(id ?? ((manual && flow.hold()) || undefined));
    },
    holdQuestion: () => flow.hold(),
    stopAnswers: () => flow.stop(),
    turnImages: (id) => [...answers.images(id), ...flow.cardImages(id)],
    screenshotAndAnswer: screenshotSender(services, session, {
      answers,
      capture(from) {
        const { meeting } = deps;
        connect("vision");
        if (from !== "screen" && meeting?.selected())
          return meeting.capture(from === "whole-tab");
        // Never the window in front when they asked for the meeting.
        if (from === "meeting")
          throw new Error("The meeting isn’t connected any more.");
        return deps.captureScreen();
      },
      caughtUp: () => audio.unread(),
      coming: flow.coming,
      reserve(given, press) {
        const request = flow.reserve(given, press);
        if (!given) return request;
        /** A question that is on a card as well is answered with this. */
        function settle() {
          const card = suggestions.list().find((s) => s.text === given);
          if (card) flow.dismiss(card.id);
        }
        return { ...request, settle };
      },
    }),
  } satisfies Partial<CallCommands>;
}

/** Discard unsent pictures even when one connected window directly replaces another. */
function meetingUpdates(
  { meeting }: LiveServices,
  { answers, flow }: Pick<ReturnType<typeof callPipelines>, "answers" | "flow">,
) {
  let connection: number | undefined;
  return () => {
    const before = connection;
    connection = meeting?.selected() ? (meeting.connection ?? 0) : undefined;
    if (before !== undefined && connection !== before) {
      answers.retry.clear();
      flow.picturesOff();
    }
    flow.sourceChanged();
  };
}
