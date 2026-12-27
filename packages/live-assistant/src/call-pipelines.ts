import { partTracker } from "./answering/part-tracker";
import { audioChange } from "./settings/apply-settings-patch";
import {
  LiveAskInputSchema,
  LiveSendSuggestionInputSchema,
  LiveSuggestionPictureInputSchema,
  type LiveAnswerAction,
  type LiveAssistantSettings,
  type LiveAssistantSettingsPatch,
} from "@nestor/contracts";
import type { LiveAssistant } from "./live-assistant";
import type { LiveAssistantDeps, LiveServices } from "./live-services";
import type { SessionController } from "./session/session-controller";
import type { createLiveRoutes } from "./live-routes";
import { createCallAudio } from "./transcription/call-audio";
import { ownSpeech } from "./transcription/own-speech";
import { soundHealth } from "./transcription/sound-health";
import { runAnswerAction } from "./answering/answer-actions";
import { createAnswerPipeline } from "./answering/answer-pipeline";
import { screenshotAction } from "./answering/screenshot-action";
import { openConnection } from "./answering/open-connection";
import { createQuestionFlow } from "./answering/question-flow";
import { answerTask } from "./answering/stream-text";
import { createSuggestions } from "./answering/suggestions";

export function callPipelines(
  services: LiveServices,
  session: SessionController,
  routes: ReturnType<typeof createLiveRoutes>,
) {
  const parts = partTracker(services, session);
  const answers = createAnswerPipeline(services, {
    session,
    model: routes.model,
    unavailable: (task) =>
      routes.status(task).answer.detail ?? "Answers are not set up.",
    changed: () => flow.refresh(),
    inFull: (question) => flow.inFull(question),
    current: (askedAt) => flow.isCurrent(askedAt),
    again: ({ sessionId, id }) =>
      act({ sessionId, turnId: id, action: "retry" }),
  });
  const own = ownSpeech();
  const suggestions = createSuggestions(services, own, () => flow.refresh());
  const flow = createQuestionFlow(services, {
    answers,
    suggestions,
    routes,
    own,
    session: session.current,
    ending: () => audio.ending(),
    unread: () => audio.unread(),
  });
  const act = (input: LiveAnswerAction) =>
    runAnswerAction(input, session, { services, answers, again: flow.again });
  const sound = soundHealth(services, {
    session: session.current,
    ready: () => !!routes.engine(),
  });
  const connect = openConnection(services, routes.model);
  const audio = createCallAudio(services, {
    session,
    routes,
    onSpeaking(active) {
      const open = session.current();
      if (active && open) connect(answerTask({ images: [] }, open));
      flow.speaking(active);
    },
    onHearing: flow.hearing,
    onSettled: flow.settled,
    onUtterance: flow.finished,
    onOwn: flow.answering,
    sound,
  });

  function stop() {
    parts.clear();
    audio.stop();
    answers.cancel();
    flow.reset();
    own.clear();
  }
  const snapshot = () => ({
    checklists: parts.snapshot(),
    sound: sound.current(),
    currentQuestion: flow.currentQuestion(),
    coming: flow.coming.list(),
    suggestions: suggestions.list(),
  });
  return {
    act,
    answers,
    suggestions,
    flow,
    audio,
    connect,
    sound,
    configure: settingsChange(services, { answers, audio, flow }),
    stop,
    parts,
    snapshot,
  };
}

/** What a call under way does when its settings change. */
function settingsChange(
  services: LiveServices,
  {
    answers,
    audio,
    flow,
  }: {
    answers: ReturnType<typeof createAnswerPipeline>;
    audio: ReturnType<typeof createCallAudio>;
    flow: ReturnType<typeof createQuestionFlow>;
  },
) {
  return (before: LiveAssistantSettings, patch: LiveAssistantSettingsPatch) => {
    const next = services.settings();
    const change = audioChange(before, next);
    const prior = before.questions;
    const visualChange =
      prior.screenQuestions !== next.questions.screenQuestions;
    expireRetry(answers, { changed: change !== "none", visualChange }, patch);
    if (change === "all") audio.rest();
    if (change === "microphone") audio.endMicrophone();
    if (prior.mode !== next.questions.mode)
      flow.changeMode(prior.mode, next.questions.mode);
    if (visualChange && prior.screenQuestions) flow.picturesOff();
    // What needs a check can depend on them.
    flow.refresh();
  };
}

export function callActions(
  {
    answers,
    flow,
    audio,
    connect,
    sound,
    suggestions,
  }: ReturnType<typeof callPipelines>,
  { services, session }: { services: LiveServices; session: SessionController },
  deps: LiveAssistantDeps,
) {
  let connected = false;
  return {
    suggestionPicture: (input) =>
      flow.changePicture(LiveSuggestionPictureInputSchema.parse(input)),
    meetingChanged: () => {
      flow.sourceChanged();
      const before = connected;
      connected = !!services.meeting?.selected();
      // A question about a meeting that was closed isn't asked again with its picture.
      if (before && !connected) answers.retry.clear();
    },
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
    screenshotAndAnswer: screenshotAction(services, session, {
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
  } satisfies Partial<LiveAssistant>;
}

function expireRetry(
  answers: ReturnType<typeof createAnswerPipeline>,
  { changed, visualChange }: { changed: boolean; visualChange: boolean },
  patch: LiveAssistantSettingsPatch,
) {
  // Another model is a way to try again, with the same picture.
  if (changed || visualChange || patch.ownSpeech !== undefined)
    answers.retry.clear();
}
