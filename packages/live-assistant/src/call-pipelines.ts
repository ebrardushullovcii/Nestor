import type {
  LiveAnswerAction,
  LiveAssistantSettings,
  LiveAssistantSettingsPatch,
} from "@nestor/contracts";
import { runAnswerAction } from "./answers/answer-actions";
import { answerTask, createAnswerPipeline } from "./answers/answer-pipeline";
import { openConnection } from "./answers/open-connection";
import type { createLiveRoutes } from "./live-routes";
import type { LiveServices } from "./ports";
import { createQuestionFlow } from "./questions/question-flow";
import { createSuggestions } from "./questions/suggestions";
import { checkedParts } from "./session/checked-parts";
import type { SessionController } from "./session/session-controller";
import { audioChange } from "./settings/apply-settings-patch";
import { createCallAudio } from "./transcription/call-audio";
import { ownSpeech } from "./transcription/own-speech";
import { questionVoice } from "./transcription/question-voice";
import { soundHealth } from "./transcription/sound-health";

function watchSound(
  services: LiveServices,
  session: SessionController,
  routes: ReturnType<typeof createLiveRoutes>,
) {
  return soundHealth(services, {
    session: session.current,
    ready: () => !!routes.engine(),
  });
}

export function callPipelines(
  services: LiveServices,
  session: SessionController,
  routes: ReturnType<typeof createLiveRoutes>,
) {
  const parts = checkedParts(services, session);
  const voice = questionVoice(services, session, {
    latest: () => flow.latestSpeech(),
    inputChanged: () => flow.inputChanged(),
    used: (at) => flow.usedClip(at),
    model: (open) => routes.model(answerTask({ images: [] }, open)),
    ending: () => audio.ending(),
  });
  const answers = createAnswerPipeline(services, {
    voice,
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
    newerSpeech: (at) => audio.newerSpeech(at),
  });
  const act = (input: LiveAnswerAction) =>
    runAnswerAction(input, session, { services, answers, again: flow.again });
  const sound = watchSound(services, session, routes);
  const connect = openConnection(services, routes.model);
  const audio = createCallAudio(services, {
    session,
    routes,
    onPacket: voice.receive,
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
    voice.reset();
    parts.clear();
    audio.stop();
    answers.cancel();
    flow.reset();
    own.clear();
  }
  return {
    voice,
    act,
    answers,
    suggestions,
    flow,
    audio,
    connect,
    sound,
    configure: settingsChange(services, { answers, audio, flow, voice }),
    stop,
    parts,
    snapshot: () => pipelineState({ voice, parts, sound, flow, suggestions }),
  };
}

/** What a call under way does when its settings change. */
function settingsChange(
  services: LiveServices,
  {
    answers,
    audio,
    voice,
    flow,
  }: {
    voice: ReturnType<typeof questionVoice>;
    answers: ReturnType<typeof createAnswerPipeline>;
    audio: ReturnType<typeof createCallAudio>;
    flow: ReturnType<typeof createQuestionFlow>;
  },
) {
  return (before: LiveAssistantSettings, patch: LiveAssistantSettingsPatch) => {
    const next = services.settings();
    const change = audioChange(before, next);
    const prior = before.questions;
    if (prior.keepRecentAudio !== next.questions.keepRecentAudio)
      voice.bufferChanged();
    if (change === "all") voice.reset();
    else if (change === "microphone" || patch.ownSpeech !== undefined)
      voice.rest();
    const visualChange =
      prior.screenQuestions !== next.questions.screenQuestions;
    expireRetry(answers, { changed: change !== "none", visualChange }, patch);
    if (change === "all") audio.rest();
    if (change === "microphone") audio.endMicrophone();
    // Also comes after a download: the new speech model is tried at once.
    if (change !== "none" || !Object.keys(patch).length) audio.retry();
    if (prior.mode !== next.questions.mode)
      flow.changeMode(prior.mode, next.questions.mode);
    if (visualChange && prior.screenQuestions) flow.picturesOff();
    // What needs a check can depend on them.
    flow.refresh();
  };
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

function pipelineState({
  voice,
  parts,
  sound,
  flow,
  suggestions,
}: {
  voice: ReturnType<typeof questionVoice>;
  parts: ReturnType<typeof checkedParts>;
  sound: ReturnType<typeof soundHealth>;
  flow: ReturnType<typeof createQuestionFlow>;
  suggestions: ReturnType<typeof createSuggestions>;
}) {
  return {
    voice: voice.state(),
    checklists: parts.snapshot(),
    sound: sound.current(),
    currentQuestion: flow.currentQuestion(),
    coming: flow.coming.list(),
    suggestions: suggestions.list(),
  };
}
