import { partTracker } from "./answering/part-tracker";
import { audioChange } from "./settings/apply-settings-patch";
import {
  LiveAskInputSchema,
  LiveSendSuggestionInputSchema,
  LiveSuggestionPictureInputSchema,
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
import { createAnswerPipeline } from "./answering/answer-pipeline";
import { screenshotAction } from "./answering/screenshot-action";
import { createQuestionFlow } from "./answering/question-flow";
import { createSuggestions } from "./answering/suggestions";
type Questions = LiveAssistantSettings["questions"];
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
  });
  const own = ownSpeech();
  const suggestions = createSuggestions(services, own);
  const flow = createQuestionFlow(services, {
    answers,
    suggestions,
    routes,
    own,
    onEarly: () => audio.hidePreview(),
    sessionId: () => session.current()?.id ?? "",
  });
  const sound = soundHealth(services, {
    session: session.current,
    ready: () => !!routes.engine(),
  });
  const audio = createCallAudio(services, {
    session,
    routes,
    onSpeaking: flow.speaking,
    onSettled: flow.settled,
    onUtterance: flow.finished,
    onOwn: flow.answering,
    sound,
  });

  function stop() {
    parts.clear();
    audio.stop(true);
    answers.cancel();
    flow.reset();
    own.clear();
  }
  function configure(
    next: LiveAssistantSettings,
    patch: LiveAssistantSettingsPatch,
  ) {
    const before = services.settings();
    const change = audioChange(before, next);
    const changed = change === "all";
    const prior = before.questions;
    const { mode, screenQuestions, checkUnclear } = next.questions;
    const visualChange = prior.screenQuestions !== screenQuestions;
    clearDisabledOverlap(services, prior, next.questions);
    expireRetry(answers, { changed: change !== "none", visualChange }, patch);
    if (changed) audio.stop(true);
    if (change === "microphone") audio.resetMicrophone();
    if (prior.mode !== mode) audio.showPending(flow.changeMode(mode));
    else if (changed || prior.checkUnclear !== checkUnclear || patch.answer)
      flow.pause(!changed && mode === "manual");
    if (visualChange && !screenQuestions) flow.picturesOff();
  }
  const snapshot = () => ({
    checklists: parts.snapshot(),
    sound: sound.current(),
    questionPreview: audio.preview(),
    pendingQuestion: flow.pendingQuestion(),
    suggestions: suggestions.list(),
  });
  return {
    answers,
    suggestions,
    flow,
    audio,
    sound,
    configure,
    stop,
    parts,
    snapshot,
  };
}

export function callActions(
  {
    answers,
    flow,
    audio,
    sound,
    suggestions,
  }: ReturnType<typeof callPipelines>,
  { services, session }: { services: LiveServices; session: SessionController },
  deps: LiveAssistantDeps,
) {
  return {
    suggestionPicture: (input) =>
      flow.changePicture(LiveSuggestionPictureInputSchema.parse(input)),
    meetingChanged: () => {
      flow.sourceChanged();
      if (!services.meeting?.selected()) answers.retry.clear();
    },
    receiveAudio(chunk) {
      sound.hear(chunk);
      audio.receive(chunk);
    },
    reportSound: (input) => sound.report(input),
    retrySound(speaker) {
      // Also starts the speech model, when that is what stopped.
      audio.retry();
      if (speaker === "me") audio.resetMicrophone();
      sound.retry(speaker);
    },
    togglePause() {
      flow.pause();
      answers.retry.clear();
      audio.stop(false);
      session.setPaused(session.current()?.status === "active");
      sound.restart();
    },
    ask: (input) => {
      flow.interrupt();
      return answers.ask({
        trigger: "typed",
        ...LiveAskInputSchema.parse(input),
      });
    },
    answerNow() {
      // Check before takeOpen marks an in-progress utterance as answered.
      const problem = answers.textProblem();
      if (
        problem &&
        (audio.preview() ||
          flow.pendingQuestion() ||
          suggestions.find()?.picture?.state !== "ready")
      )
        return Promise.reject(new Error(problem));
      return flow.answerNow(audio.takeOpen());
    },
    sendSuggestion: (input) =>
      flow.send(input ? LiveSendSuggestionInputSchema.parse(input) : {}),
    dismissSuggestion: (id) => flow.dismiss(id),
    turnImages: (id) => [...answers.images(id), ...flow.cardImages(id)],
    screenshotAndAnswer: screenshotAction(services, session, {
      answers,
      capture(from) {
        const { meeting } = deps;
        if (from !== "screen" && meeting?.selected())
          return meeting.capture(from === "whole-tab");
        // Never the window in front when they asked for the meeting.
        if (from === "meeting")
          throw new Error("The meeting isn’t connected any more.");
        return deps.captureScreen();
      },
      answered(question) {
        const card = suggestions.list().find((s) => s.text === question);
        if (card) flow.dismiss(card.id);
      },
      spoken: () =>
        audio.preview() || flow.pendingQuestion() || flow.recentQuestion(),
      reserve: flow.reserve,
    }),
  } satisfies Partial<LiveAssistant>;
}

function clearDisabledOverlap(
  services: LiveServices,
  prior: Questions,
  next: Questions,
) {
  if (
    prior.recoverOverlap !== next.recoverOverlap ||
    prior.speakerNames !== next.speakerNames
  )
    services.meeting?.overlap?.clear();
}

function expireRetry(
  answers: ReturnType<typeof createAnswerPipeline>,
  { changed, visualChange }: { changed: boolean; visualChange: boolean },
  patch: LiveAssistantSettingsPatch,
) {
  if (changed || visualChange || patch.speechContext || patch.answer)
    answers.retry.clear();
}
