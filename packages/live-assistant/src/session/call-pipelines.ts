import { partTracker } from "../answering/part-tracker";
import { audioChange } from "../settings/apply-settings-patch";
import {
  LiveAskInputSchema,
  LiveSendSuggestionInputSchema,
  type LiveAssistantSettings,
  type LiveAssistantSettingsPatch,
} from "@nestor/contracts";
import type { LiveAssistant } from "../live-assistant";
import type { LiveAssistantDeps, LiveServices } from "../live-services";
import type { SessionController } from "./session-controller";
import type { createLiveRoutes } from "../live-routes";
import { createCallAudio } from "../transcription/call-audio";
import { createAnswerPipeline } from "../answering/answer-pipeline";
import { screenshotAction } from "../answering/screenshot-action";
import { createQuestionFlow } from "../answering/question-flow";
import { createSuggestions } from "../answering/suggestions";
type Questions = LiveAssistantSettings["questions"];
function groupingChanged(before: Questions, next: Questions) {
  return (
    before.smart !== next.smart || before.joinFollowUps !== next.joinFollowUps
  );
}
function visualChangeFor(before: Questions, next: Questions) {
  return (
    before.visuals !== next.visuals ||
    before.followShare !== next.followShare ||
    before.checkViews !== next.checkViews
  );
}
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
  const suggestions = createSuggestions(services);
  const flow = createQuestionFlow(services, {
    answers,
    suggestions,
    routes,
    sessionId: () => session.current()?.id ?? "",
  });
  const audio = createCallAudio(services, {
    session,
    routes,
    onSpeech: flow.speechStarted,
    onUtterance: (speech) => flow.finished(speech),
  });

  function stop() {
    parts.clear();
    audio.stop();
    answers.cancel();
    flow.reset();
  }
  function updateAudio(
    change: ReturnType<typeof audioChange>,
    prior: Questions,
    next: Questions,
  ) {
    if (change === "all") return audio.stop();
    if (change === "microphone") audio.resetMicrophone();
    if (prior.waitForPauseMs !== next.waitForPauseMs)
      audio.setPause(next.waitForPauseMs);
  }
  function configure(
    next: LiveAssistantSettings,
    patch: LiveAssistantSettingsPatch,
  ) {
    const before = services.settings();
    const change = audioChange(before, next);
    const changed = change === "all";
    const prior = before.questions;
    const { mode, visuals, maxSuggestions } = next.questions;
    const visualChange = visualChangeFor(prior, next.questions);
    clearDisabledOverlap(services, prior, next.questions);
    expireRetry(answers, { changed: change !== "none", visualChange }, patch);
    updateAudio(change, prior, next.questions);
    if (prior.mode !== mode) audio.showPending(flow.changeMode(mode));
    else if (changed || groupingChanged(prior, next.questions) || patch.answer)
      flow.pause(!changed && mode === "manual");
    else if (visualChange) flow.sourceChanged();
    if (changed || visualChange) suggestions.detach(visuals === "manual");
    if (maxSuggestions < prior.maxSuggestions)
      suggestions.limit(maxSuggestions);
  }
  return { answers, suggestions, flow, audio, configure, stop, parts };
}

export function callActions(
  { answers, flow, audio, suggestions }: ReturnType<typeof callPipelines>,
  session: SessionController,
  deps: LiveAssistantDeps,
) {
  return {
    attachMeetingWindow: flow.attach,
    meetingChanged: () => {
      flow.sourceChanged();
      answers.retry.clear();
      suggestions.detach();
    },
    receiveAudio: audio.receive,
    togglePause() {
      flow.pause();
      answers.retry.clear();
      audio.stop();
      session.setPaused(session.current()?.status === "active");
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
          !suggestions.find()?.includeWindow)
      )
        return Promise.reject(new Error(problem));
      return flow.answerNow(audio.takeOpen());
    },
    sendSuggestion: (input) =>
      flow.send(input ? LiveSendSuggestionInputSchema.parse(input) : {}),
    dismissSuggestion: (id) => flow.dismiss(id),
    screenshotAndAnswer: screenshotAction(session, answers, {
      capture: () =>
        deps.meeting?.selected()
          ? deps.meeting.capture()
          : deps.captureScreen(),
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
