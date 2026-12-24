import type { LiveAssistantSettings, LiveSession } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { LiveRoutes } from "../live-routes";
import type { OwnPhrase, OwnSpeech } from "../transcription/own-speech";
import { leftOpen } from "../transcription/phrase-end";
import type { Utterance } from "../transcription/their-phrases";
import type { AnswerPipeline } from "./answer-pipeline";
import { joinWords } from "./asked-phrases";
import { withShown } from "./asked-words";
import { comingAnswers } from "./coming-answers";
import { currentQuestion } from "./current-question";
import { openPhrase, type OpenPhrase } from "./open-phrase";
import type { SendDeps } from "./pressed-question";
import { questionSender } from "./send-question";
import { ANSWERED_WORDS, type Suggestions } from "./suggestions";
import { visualQuestion } from "./visual-question";
import { questionThread } from "./question-thread";
import { stopAnswer } from "./stop-answers";

interface FlowDeps {
  readonly answers: AnswerPipeline;
  readonly suggestions: Suggestions;
  readonly routes: LiveRoutes;
  readonly own: OwnSpeech;
  readonly session: () => LiveSession | null;
  /** The last words are being written down. */
  readonly ending: () => boolean;
  /** Until what they have said by now is read. Undefined when it is. */
  readonly unread: () => Promise<void> | undefined;
}

export function createQuestionFlow(services: LiveServices, deps: FlowDeps) {
  const { suggestions, answers, session } = deps;
  const sessionId = () => session()?.id ?? "";
  /** Paused or ending, only what the person asks for goes to the AI. */
  const awake = () => session()?.status === "active" && !deps.ending();
  const coming = comingAnswers(services, {
    preview: answers.preview,
    changed: () => current.refresh(),
  });
  const phrase = openPhrase(services, {
    changed: () => current.refresh(),
    cut: () => thread.cut(phrase.unasked),
  });
  const image = visualQuestion(
    services,
    { answers, suggestions, awake, coming },
    {
      toCard: (question, card) => thread.toCard(question, card),
      shown: (question) => {
        suggestions.answered(question);
        phrase.used(question);
      },
    },
  );
  const thread = questionThread(services, {
    image,
    own: deps.own,
    press: () => sender,
    model: () => deps.routes.model("compaction"),
    sessionId,
    awake,
    changed: () => current.refresh(),
  });
  const current = currentQuestion(services, {
    ...thread,
    ...phrase,
    cards: suggestions.list,
    card: () => suggestions.find(),
    coming: coming.list,
    pressed: coming.pressed,
    repeats: (now) => sender.repeats(now),
    last: () => lastHeard(phrase, suggestions),
  });
  const parts = { answers, suggestions, coming, image, thread, phrase };
  const sender = questionSender({
    ...parts,
    read: current.read,
    caughtUp: deps.unread,
    sessionId,
    awake,
  });
  return {
    speaking: thread.speaking,
    ...listening(parts, sender.grow),
    inFull: phrase.inFull,
    ...automation(services, { image, thread, current }, deps),
    ...sender,
    currentQuestion: current.snapshot,
    coming,
    stop: () => stopAnswer(parts),
    dismiss: dismissing(parts),
    reset: () => {
      image.composing(false);
      image.auto.stop();
      thread.reset();
      image.interrupt();
      suggestions.clear();
      image.cards.clear();
      phrase.clear();
      coming.clear();
    },
  };
}

/** What they said last, with the question it is part of. */
function lastHeard(phrase: OpenPhrase, { holding }: Suggestions) {
  const said = phrase.last();
  if (!said) return;
  const text = holding(said.text) ?? joinWords(said.rest?.asked, said.text);
  return { said, text };
}

/** Its own sentence goes with it, also what they added by now. A new one stays. */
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
    const open = phrase.open();
    const early = thread.early();
    const growing = early?.card === removed.id ? early.speech : undefined;
    const heard = [
      ...(open ? [open] : []),
      ...thread.said().map(({ speech }) => speech),
    ];
    const own = heard
      .filter((speech) => speech.utteranceId === utteranceId)
      // Behind words that went out already, only a card that still grows has them.
      .filter(({ rest }) => growing ?? !rest)
      .map((speech) => ({
        ...speech,
        text: withShown((growing ?? removed).text, speech.text),
      }));
    thread.dismiss(removed);
    phrase.dismissed({ ...removed, utteranceId }, own.slice(0, 1));
  };
}

/** What they say, without the words that were asked already. */
function listening(
  { thread, phrase, answers }: Pick<SendDeps, "thread" | "phrase" | "answers">,
  grow: ReturnType<typeof questionSender>["grow"],
) {
  /** The sentence that went out has other words by now: before its answer has one, it is asked anew. */
  function again(speech: Utterance) {
    const end = phrase.byNow(speech);
    const topic = end?.other ? thread.sentAs(end.asked) : undefined;
    if (!end || !topic) return;
    grow({ ...topic.speech, text: end.text }, topic, [end.within]);
  }
  function finished(speech: Utterance) {
    again(speech);
    const rest = phrase.unasked(speech);
    if (!rest) {
      const end = phrase.completed(speech);
      if (end) {
        thread.completed(end.asked, end.text);
        answers.completed();
      }
      return phrase.hearing(null);
    }
    phrase.finished(rest);
    thread.finished(rest);
  }
  return {
    hearing: phrase.hearing,
    settled: (speech: Utterance) => {
      if (!leftOpen(speech.text)) again(speech);
      const rest = phrase.unasked(speech);
      if (rest) thread.settled(rest);
    },
    finished,
  };
}
function automation(
  services: LiveServices,
  {
    image,
    thread,
    current,
  }: Pick<SendDeps, "image" | "thread"> & {
    current: Pick<ReturnType<typeof currentQuestion>, "refresh">;
  },
  { own, suggestions, answers }: FlowDeps,
) {
  return {
    /** What they asked stays: an answer nobody has seen becomes a card. */
    changeMode(...modes: LiveAssistantSettings["questions"]["mode"][]) {
      answers.stayOffline();
      if (modes.includes("manual")) thread.manualTurned();
      image.auto.dropEarly();
      image.auto.giveUp();
    },
    /** They asked nothing after that, and nobody answered it. */
    isCurrent(askedAt: string) {
      const waiting = thread.waiting()?.speech;
      const asked = [...suggestions.waiting(), image.auto.unseen(), waiting];
      return (
        !asked.some((one) => one && one.heardAt > askedAt) &&
        own.words(askedAt) < ANSWERED_WORDS
      );
    },
    /** The person talks themselves, maybe answering what still waits. */
    answering: (line: OwnPhrase) => {
      own.hear(line);
      suggestions.answering(thread.early()?.card);
      // A question on no card is over by that too.
      current.refresh();
    },
    refresh: current.refresh,
    interrupt: () => image.interrupt(),
    /** The meeting came back, was replaced or is gone, or a Pause is over. */
    sourceChanged() {
      if (!services.meeting?.selected()) image.sourceGone();
      image.cards.refresh();
      // An answer whose picture went with it takes no more words.
      current.refresh();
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
