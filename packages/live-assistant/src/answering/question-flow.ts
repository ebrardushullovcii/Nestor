import type { LiveAssistantSettings, LiveSession } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { LiveRoutes } from "../live-routes";
import type { OwnSpeech } from "../transcription/own-speech";
import type { Utterance } from "../transcription/their-phrases";
import type { AnswerPipeline } from "./answer-pipeline";
import { currentQuestion } from "./current-question";
import { openPhrase, type OpenPhrase } from "./open-phrase";
import type { SendDeps } from "./pressed-question";
import { questionSender } from "./send-question";
import type { Suggestions } from "./suggestions";
import { visualQuestion } from "./visual-question";
import { questionThread } from "./question-thread";

interface FlowDeps {
  readonly answers: AnswerPipeline;
  readonly suggestions: Suggestions;
  readonly routes: LiveRoutes;
  readonly own: OwnSpeech;
  readonly session: () => LiveSession | null;
  /** The last words are being written down. */
  readonly ending: () => boolean;
}

export function createQuestionFlow(services: LiveServices, deps: FlowDeps) {
  const { suggestions, answers, session } = deps;
  const sessionId = () => session()?.id ?? "";
  /** Paused or ending, only what the person asks for goes to the AI. */
  const awake = () => session()?.status === "active" && !deps.ending();
  const phrase = openPhrase(services, {
    changed: () => current.refresh(),
    cut: () => thread.cut(phrase.unasked),
  });
  const image = visualQuestion(
    services,
    { answers, suggestions, awake },
    {
      toCard: (card) => thread.toCard(card),
      shown: (question) => {
        suggestions.answered(question);
        phrase.used(question);
      },
    },
  );
  const thread = questionThread(services, {
    image,
    own: deps.own,
    model: () => deps.routes.model("compaction"),
    sessionId,
    awake,
    changed: () => current.refresh(),
  });
  const { early, held, waiting, said } = thread;
  const current = currentQuestion(services, {
    card: () => suggestions.find(),
    early,
    held,
    waiting,
    said,
    phrase,
  });
  const sender = questionSender({
    answers,
    suggestions,
    image,
    thread,
    phrase,
    read: current.read,
    sessionId,
    manual: manual(services),
  });
  return {
    speaking: thread.speaking,
    ...listening(thread, phrase),
    ...automation(services, image, deps),
    ...sender,
    currentQuestion: current.snapshot,
    refresh: current.refresh,
    interrupt: () => image.interrupt(),
    dismiss: dismissing({ suggestions, image, thread, phrase }),
    /** What they asked stays: an answer nobody has seen becomes a card. */
    changeMode(mode: LiveAssistantSettings["questions"]["mode"]) {
      if (mode === "manual") thread.toManual();
      image.auto.dropEarly();
      image.auto.giveUp();
    },
    reset: () => {
      image.composing(false);
      image.auto.stop();
      thread.reset();
      image.interrupt();
      suggestions.clear();
      image.cards.clear();
      phrase.clear();
    },
  };
}

/** Its own sentence goes with it, also what they added by now. */
function dismissing({
  suggestions,
  image,
  thread,
  phrase,
}: Pick<SendDeps, "suggestions" | "image" | "thread" | "phrase">) {
  return (id?: string) => {
    const removed = suggestions.take(id);
    if (!removed) return;
    image.cancelCard(removed.id);
    const { utteranceId = removed.id } = removed;
    const open = phrase.phrase();
    const heard = [
      ...(open ? [open] : []),
      ...thread.said().map(({ speech }) => speech),
    ];
    // Two voices told apart: its words can be in the other one now.
    const on = heard.filter(
      ({ mixed, text }) =>
        mixed && (removed.text.includes(text) || text.includes(removed.text)),
    );
    const own = heard.filter((speech) => speech.utteranceId === utteranceId);
    thread.dismiss(removed);
    phrase.dismissed(
      { ...removed, utteranceId },
      on.length ? on : own.slice(0, 1),
    );
  };
}

const manual = (services: LiveServices) => () =>
  services.settings().questions.mode === "manual";

/** What they say, without the words that were asked already. */
function listening(
  thread: ReturnType<typeof questionThread>,
  phrase: OpenPhrase,
) {
  function finished(speech: Utterance) {
    const rest = phrase.unasked(speech);
    if (!rest) {
      const asked = phrase.completed(speech);
      if (asked) thread.completed(speech, asked);
      return phrase.hearing(null);
    }
    phrase.finished(rest);
    thread.finished(rest);
  }
  return {
    answered: phrase.answered,
    hearing: phrase.hearing,
    settled: (speech: Utterance) => {
      const rest = phrase.unasked(speech);
      if (rest) thread.settled(rest);
    },
    finished,
    /** They are no longer heard: what they were saying ends here. */
    unheard: () => {
      const open = phrase.phrase();
      if (open) finished(open);
    },
  };
}
function automation(
  services: LiveServices,
  image: ReturnType<typeof visualQuestion>,
  { own, suggestions }: FlowDeps,
) {
  return {
    /** The person talks themselves, maybe answering what still waits. */
    answering: (line: { text: string; startedAt: string }) => {
      own.hear(line);
      suggestions.answering();
    },
    /** The meeting came back, was replaced or is gone. */
    sourceChanged() {
      if (!services.meeting?.selected()) image.sourceGone();
      image.cards.refresh();
    },
    picturesOff: image.cards.clear,
    changePicture: image.cards.change,
    cardImages: image.cards.read,
    drafting(value: boolean) {
      image.composing(value);
      if (value) image.auto.giveUp();
    },
  };
}
