import type {
  LiveAssistantSettings,
  LiveSession,
  LiveTurn,
} from "@nestor/contracts";
import type { AnswerPipeline } from "../answers/answer-pipeline";
import { comingAnswers } from "../answers/coming-answers";
import { hasQuestion, withShown } from "../language/compare-words";
import { leftOpen } from "../language/phrase-end";
import {
  joinWords,
  type Question,
  type Topic,
  type Utterance,
} from "../language/speech";
import type { LiveRoutes, LiveServices } from "../ports";
import { isLate } from "../timing";
import { joinedSpans } from "../transcription/question-sound";
import type { OwnPhrase, OwnSpeech } from "../transcription/own-speech";
import { currentQuestion } from "./current-question";
import { openPhrase, type OpenPhrase } from "./open-phrase";
import type { SendDeps } from "./pressed-question";
import { questionCards } from "./question-cards";
import { questionThread } from "./question-thread";
import { questionSender } from "./send-question";
import { ANSWERED_WORDS, type Suggestions, TOO_LATE_MS } from "./suggestions";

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
  readonly newerSpeech: (at: string) => boolean;
}

export function createQuestionFlow(services: LiveServices, deps: FlowDeps) {
  const { suggestions, answers, session } = deps;
  const sessionId = () => session()?.id ?? "";
  /** Paused or ending, only what the person asks for goes to the AI. */
  const awake = () => session()?.status === "active" && !deps.ending();
  const coming = comingAnswers(services, {
    preview: answers.preview,
    changed: () => current.refresh(),
    waitingFor: (id) => cards.auto.waitingFor(id, thread.isSpeaking()),
  });
  const phrase = openPhrase(services, {
    changed: () => current.refresh(),
    cut: () => thread.cut(phrase.unasked),
  });
  const cards = questionCards(
    services,
    { answers, suggestions, awake, coming },
    {
      toCard: (question, card) => thread.toCard(question, card),
      shown: (question) => {
        suggestions.answered(question);
        // As after a press: older cards make room for the newer answer.
        suggestions.passBefore(question);
        phrase.used(question);
      },
    },
  );
  const thread = questionThread(services, {
    cards,
    stillCurrent: (speech) =>
      !isLate(services, speech, TOO_LATE_MS) &&
      !suggestions.overtaken(speech) &&
      deps.own.words(speech.heardAt) < ANSWERED_WORDS &&
      !deps.newerSpeech(speech.heardAt),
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
  const parts = { answers, suggestions, coming, cards, thread, phrase };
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
    ...automation(services, { cards, thread, current }, deps),
    ...sender,
    currentQuestion: current.snapshot,
    latestSpeech: () =>
      latestPhrase(current.read()?.speech ?? phrase.last(), phrase.asked()),
    inputChanged: () => cards.auto.dropEarly(),
    coming,
    stop: () => stopAnswer(parts),
    dismiss: dismissing(parts),
    reset: () => resetFlow(parts),
  };
}

function resetFlow({
  cards,
  thread,
  suggestions,
  phrase,
  coming,
}: Parts & { phrase: OpenPhrase }) {
  cards.auto.stop();
  thread.reset();
  cards.interrupt();
  suggestions.clear();
  cards.pictures.clear();
  phrase.clear();
  coming.clear();
}

/** After an answer a previous card can still be on screen. Attach the newer question. */
function latestPhrase(
  waiting: Utterance | undefined,
  asked: Utterance | undefined,
) {
  return asked?.text && (!waiting || asked.heardAt > waiting.heardAt)
    ? asked
    : waiting;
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
  cards,
  thread,
  phrase,
}: Pick<SendDeps, "suggestions" | "cards" | "thread" | "phrase">) {
  return (id?: string) => {
    const removed = suggestions.take(id);
    if (!removed) return;
    cards.cancelCard(removed.id);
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
    grow(
      {
        ...topic.speech,
        spans: joinedSpans([topic.speech, speech]),
        text: end.text,
      },
      topic,
      [end.within],
    );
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
    cards,
    thread,
    current,
  }: Pick<SendDeps, "cards" | "thread"> & {
    current: Pick<ReturnType<typeof currentQuestion>, "refresh">;
  },
  { own, suggestions, answers }: FlowDeps,
) {
  return {
    /** What they asked stays: an answer nobody has seen becomes a card. */
    changeMode(...modes: LiveAssistantSettings["questions"]["mode"][]) {
      answers.stayOffline();
      if (modes.includes("manual")) thread.manualTurned();
      cards.auto.dropEarly();
      cards.auto.giveUp();
    },
    /** They asked nothing after that, and nobody answered it. */
    isCurrent(askedAt: string) {
      const waiting = thread.waiting()?.speech;
      const asked = [...suggestions.waiting(), cards.auto.unseen(), waiting];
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
    /** The meeting came back, was replaced or is gone, or a Pause is over. */
    sourceChanged() {
      if (!services.meeting?.selected()) cards.sourceGone();
      cards.pictures.refresh();
      // An answer whose picture went with it takes no more words.
      current.refresh();
    },
    picturesOff() {
      // Drop only unseen visual drafts. Explicitly attached images stay manual.
      cards.auto.halt((item) => item.question.visual);
      cards.pictures.clear();
    },
    changePicture: cards.pictures.change,
    cardImages: cards.pictures.read,
  };
}

type Parts = Omit<
  SendDeps,
  "phrase" | "read" | "caughtUp" | "sessionId" | "awake"
>;

/**
 * Stops the newest answer they see on its way: the last box. Pressed again, the
 * one before it. A question that nothing was written for is on a card again,
 * and nothing answers it by itself.
 */
function stopAnswer(parts: Parts) {
  const { answers, coming, cards, thread } = parts;
  // The press puts its own question back.
  const next = coming.stop(!!answers.writing());
  if (next) thread.stopped(next);
  const id = next?.id ?? answers.writing()?.id;
  const turn = answers.stop(id);
  const topic = turn && thread.stopped(turn);
  // What they can't see yet goes on, unless it adds to that one.
  cards.auto.halt((one) => one.id === id || thread.addsToStopped(one.question));
  if (turn && waits(parts, turn, topic)) {
    // The person's edit stays.
    const asIs = turn.sentAs === "edited" ? undefined : topic?.speech;
    const question = asIs ?? asQuestion(turn);
    const card =
      cardOf(parts, turn, topic) ??
      cards.card(question, undefined, { passed: false });
    thread.toCard(question, card);
  }
  coming.changed();
}

/** They asked it aloud, and no words of an answer to it came since, nor to what it grew to. */
function waits({ answers }: Parts, turn: LiveTurn, topic: Topic | undefined) {
  const { heardAt = "", text = turn.question } = topic?.speech ?? {};
  const asked = [turn.question, text];
  if (!turn.heard || topic?.dismissed) return false;
  return !answers.answered(turn, asked, heardAt);
}

/** The card it is on by now, also with what they add to it at this moment. */
function cardOf(
  { suggestions, thread }: Parts,
  { question }: LiveTurn,
  topic: Topic | undefined,
) {
  const early = thread.early();
  const card = topic && early?.topic === topic ? early.card : topic?.card;
  const on = suggestions
    .list()
    .find(({ id, text }) => id === card || hasQuestion(text, question));
  return on?.id;
}

/** From so long ago that only its turn still knows it. */
const asQuestion = (turn: LiveTurn): Question => ({
  utteranceId: turn.utteranceId ?? turn.id,
  text: turn.question,
  heardAt: turn.createdAt,
  visual: false,
  continued: false,
  plain: true,
  update: false,
});
