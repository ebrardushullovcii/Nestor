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
import { soundHealth } from "./transcription/sound-health";

export function callPipelines(
  services: LiveServices,
  session: SessionController,
  routes: ReturnType<typeof createLiveRoutes>,
) {
  const parts = checkedParts(services, session);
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
    newerSpeech: (at) => audio.newerSpeech(at),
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
