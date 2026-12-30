import { spansOf } from "../transcription/question-sound";
import type {
  LiveSendSuggestionInput,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import type { Press } from "../answers/coming-answers";
import { hasQuestion, includesQuestion } from "../language/compare-words";
import type { Question, Topic, Utterance } from "../language/speech";
import type { AnswerAsk } from "../prompt/answer-request";
import { untilStopped } from "../timing";
import type { CurrentQuestion } from "./current-question";
import { type Asked, pressing, type SendDeps } from "./pressed-question";

export class NothingHeard extends Error {
  constructor() {
    super("Nothing new to answer yet. Waiting for them to speak.");
  }
}
/** The AI has it already, so its answer appears as soon as it can. */
async function onItsWay(
  { cards, sessionId }: SendDeps,
  { held, grown }: CurrentQuestion,
) {
  if (!held || grown || !cards.auto.asked()) return null;
  const call = sessionId();
  const ready = await cards.auto.now();
  if (!ready?.turn && call !== sessionId()) throw new Error("The call ended.");
  return ready;
}

/** With what they added since the press. */
const grownTo = (now: CurrentQuestion, speech: Question): CurrentQuestion => ({
  ...now,
  speech,
  visual: speech.visual,
  scope: speech.scope,
});

interface Which {
  /** The one they chose, so more words are no other question. */
  readonly one?: boolean;
  /** The answer whose place it takes. */
  readonly about?: number;
}

/** Sends what they see, and what is being added to it at this moment. */
function answering(deps: SendDeps, pressed: ReturnType<typeof pressing>) {
  const { read, answers } = deps;
  /** There is no newer question than the one being answered. */
  function onScreen(press: Press) {
    const turn = answers.writing();
    if (!turn) throw new NothingHeard();
    press.shown();
    return (turn.quiet ? answers.again(turn.id) : null) ?? turn;
  }
  function out(now: CurrentQuestion, press: Press, about?: number) {
    const { card, grown } = now;
    const take = () => pressed.ofAll(press, now);
    const look = card && !grown ? undefined : now;
    return sendOut(deps, { ...askOf(now), about }, { card, look, take, press });
  }
  return async function answer(
    press: Press,
    { one = false, about }: Which = {},
  ): Promise<LiveTurn | null> {
    const now = read();
    const before = pressed.twice(now?.speech, one);
    if (before) return before.also(press.shown);
    if (!now) return onScreen(press);
    const meanwhile = pressed.meanwhile();
    const ready = await untilStopped(press.signal, onItsWay(deps, now));
    if (ready?.turn) {
      // It began by itself, so it doesn't know whose place it takes.
      if (about !== undefined) answers.replace({ question: "", about });
      press.shown();
      return ready.turn;
    }
    if (!ready) {
      if (ready === undefined) throw new Error(OVERTAKEN);
      return out(now, press, about);
    }
    // They can have added to it. Another press can have sent it.
    const all = grownTo(now, ready.question);
    const grown = all.speech.text !== now.speech.text;
    return meanwhile(all.speech) ?? out(all, { ...press, grown }, about);
  };
}

/** All they see, when the edit began with those words. */
const whole = (
  now: CurrentQuestion | null,
  { id, heard }: Partial<LiveSendSuggestionInput> = {},
) => (now?.card?.id === id && now?.speech.text === heard ? now : null);

/** The words an edit is of, which are asked with it. */
const editing = (
  pressed: ReturnType<typeof pressing>,
  { card, press }: { card: LiveSuggestion; press: Press },
  all: CurrentQuestion | null,
) => ({
  heard: all?.speech.text ?? card.text,
  spans: spansOf(all?.speech ?? card),
  take: () => (all ? pressed.ofAll(press, all) : pressed.ofCard(press, card)),
});

/** What they had said by the press goes along, also when it is read a moment later. */
async function onceRead(
  { read, caughtUp, sessionId, coming }: SendDeps,
  { id, signal }: Press,
  answer: () => Promise<LiveTurn | null>,
) {
  const unread = caughtUp();
  if (!unread) return answer();
  const call = sessionId();
  const before = read();
  // An automatic answer shows for itself that it is coming.
  const hide =
    before && !before.held
      ? coming.add({ ...askOf(before), id }, { card: before.card?.id })
      : undefined;
  try {
    await untilStopped(signal, unread);
    if (call !== sessionId()) throw new Error("The call ended.");
    // Answered by itself, or dismissed, in the meantime.
    return before && !read() ? null : await answer();
  } finally {
    hide?.();
  }
}

/** The words a picture goes out with, and the phrase they are from, so the review shows them together. */
const heardIn = (speech?: Utterance) => {
  const { text = "", utteranceId } = speech ?? {};
  return {
    ...(speech ? { spans: spansOf(speech) } : {}),
    question: text,
    heard: text,
    ...(text && utteranceId ? { utteranceId } : {}),
  };
};

/** With nothing else to answer, the card they dismissed last is back. */
function dismissedLast({ read, coming, answers, ...from }: SendDeps) {
  if (read() || coming.list().length || answers.writing()) return;
  const card = from.phrase.slipped();
  return card && from.cards.card(card, undefined, { passed: false });
}

/** What they ask now, put on a card when it is on none. */
function onCard({ read }: SendDeps, pressed: ReturnType<typeof pressing>) {
  const now = read();
  if (now && !now.card && !now.held) pressed.toCard(now);
  return read()?.card?.id ?? null;
}

/** Every way a person sends what was asked. */
export function questionSender(deps: SendDeps) {
  const { suggestions, cards, phrase, thread, read, coming } = deps;
  const pressed = pressing(deps);
  const answer = answering(deps, pressed);
  /** One card, as it is shown. The newest goes out with what is being added to it. */
  function sendCard(input: LiveSendSuggestionInput | undefined, press: Press) {
    const { id, question, image } = input ?? {};
    const card = suggestions.find(id);
    if (!card) throw new Error("There is no suggestion to send.");
    if (question === undefined && !image && read()?.card?.id === card.id)
      return answer(press, { one: true });
    const { utteranceId, update } = card;
    const all = whole(read(), input);
    const { heard, spans, take } = editing(pressed, { card, press }, all);
    const text = question ?? heard;
    const ask: AnswerAsk = {
      trigger: "suggestion",
      question: text,
      spans,
      heard,
      utteranceId,
      update,
      sentAs: text === heard ? "as_is" : "edited",
      images: image ? [image] : [],
    };
    return sendOut(deps, ask, { card, take, press });
  }
  return {
    ...addedToPress(deps, pressed),
    usedClip: (at: string | undefined) => pressed.usedClip(at),
    answerNow: () =>
      coming.press((press) =>
        onceRead(deps, press, () => {
          const id = dismissedLast(deps);
          return id ? sendCard({ id }, press) : answer(press);
        }),
      ),
    /** Try again: with what was added to that question by now. Null when it goes as it was: another one is asked now, the person wrote it, or it had a picture, which was of that question. */
    again: ({ seq, question, heard, ...turn }: LiveTurn) => {
      if (turn.trigger === "typed") return null;
      const asItWas = turn.sentAs === "edited" || turn.attachments.length > 0;
      const now = asItWas ? undefined : read()?.speech;
      const same =
        now &&
        (hasQuestion(now.text, question) ||
          hasQuestion(now.text, thread.sentAs(heard)?.speech.text ?? question));
      return same
        ? coming.press((press) => answer(press, { one: true, about: seq }))
        : null;
    },
    hold: () => onCard(deps, pressed),
    /** Pressing Answer now is the same press once more. */
    repeats: (now: CurrentQuestion) => !!pressed.twice(now.speech, false),
    send: (input?: LiveSendSuggestionInput) =>
      coming.press(async (press) => sendCard(input, press)),
    /** For a picture that goes out with what they are asking now. */
    reserve(given: string, by: Press) {
      const press = { ...by, picture: true };
      const now = given ? null : read();
      const request = cards.reserve(now?.card?.id);
      const asks = given
        ? { question: given, heard: null }
        : heardIn(now?.speech ?? phrase.justAsked());
      const asked = now
        ? pressed.ofAll(press, now)
        : asks.heard === null
          ? undefined
          : pressed.takeOver(press, asks.heard);
      return {
        ...request,
        card: now?.card?.id,
        asks,
        settle: () => asked?.accepted(),
        release: () => {
          request.release();
          asked?.failed();
        },
      };
    },
  };
}

/**
 * What they add before a pressed answer has a word goes with it: the same press
 * asks all of it anew, with the picture it had. Later words wait on a card.
 */
function addedToPress(deps: SendDeps, pressed: ReturnType<typeof pressing>) {
  const { answers, coming, awake } = deps;
  /** Nothing goes out in Pause, a newer press isn't disturbed, and a person looks at doubtful words first. */
  function growing(question: Question, topic: Topic) {
    if (!awake() || question.unclear || question.mixed) return;
    const before = pressed.growing(topic);
    return before && !coming.pressedSince(before.at) ? before : undefined;
  }
  function again(
    question: Question,
    { ask: before, at }: { ask: AnswerAsk; at: number },
    within: readonly Utterance[],
  ) {
    const { visual, scope } = question;
    const now = { speech: question, visual, scope, grown: true, within };
    const { text, utteranceId } = question;
    const heard = before.heard ? text : null;
    const ask = {
      ...before,
      question: text,
      heard,
      utteranceId,
      spans: spansOf(question),
    };
    answers.replace(ask);
    return coming.press((by) => {
      const press = { ...by, at, grown: true };
      const take = () => pressed.ofAll(press, now);
      const look = before.images.length ? undefined : now;
      return sendOut(deps, ask, { look, take, press });
    });
  }
  return {
    /** Whether the answer to it has begun. Undefined when nobody pressed for it. */
    pressedFor: (topic: Topic) => {
      const held = deps.cards.auto.pressed();
      return held && includesQuestion(topic.speech, held)
        ? "waiting"
        : pressed.pressedFor(topic);
    },
    canGrow: (question: Question, topic: Topic | null) =>
      !!topic && !!growing(question, topic),
    /** False when no press can take it any more. */
    grow: (
      question: Question,
      topic: Topic | null,
      within: readonly Utterance[] = [],
    ) => {
      const before = topic && growing(question, topic);
      // When it can't go out it is on a card again, like after any press.
      if (before) void again(question, before, within).catch(() => undefined);
      return !!before;
    },
  };
}

const OVERTAKEN = "Another question went out first.";

/** The question they see, as it goes to the AI. */
function askOf({ speech, card, grown }: CurrentQuestion): AnswerAsk {
  const { text, utteranceId } = speech;
  return {
    // Nothing was added, so it goes out as the card it is.
    ...(card && !grown
      ? { trigger: "suggestion", sentAs: "as_is" }
      : { trigger: "answer_now" }),
    question: text,
    spans: spansOf(speech),
    heard: text,
    utteranceId,
    update: card?.update,
    images: [],
  };
}

interface Send {
  readonly card?: LiveSuggestion | undefined;
  /** Takes a picture when the question points at one. */
  readonly look?: CurrentQuestion | undefined;
  readonly take: () => Asked;
  readonly press: Press;
}

/** One question on its way out, with its box until the answer has its place. */
async function sendOut(
  { answers, cards, coming }: SendDeps,
  question: AnswerAsk,
  { card, look, take, press }: Send,
): Promise<LiveTurn> {
  const problem = !question.images.length && answers.textProblem();
  if (problem && card?.picture?.state !== "ready") throw new Error(problem);
  const ask = { ...question, id: press.id };
  const request = cards.reserve(card?.id);
  const { accepted, failed } = take();
  const hide = coming.add(ask, { card: card?.id });
  let out = false;
  try {
    // An explicit picture already belongs to these words. Never replace it
    // with a later frame from the meeting.
    const withPicture = () => {
      if (ask.images.length) return ask;
      if (card?.picture) return cards.forCard(ask, card.id);
      return look ? cards.forNow(ask, look, request.signal) : ask;
    };
    const whole = await untilStopped<AnswerAsk>(press.signal, withPicture());
    if (!request.current()) throw new Error(OVERTAKEN);
    return answers.ask(whole, {
      at: press.at,
      accepted() {
        out = true;
        hide();
        press.shown();
        accepted();
      },
    });
  } finally {
    hide();
    request.release();
    if (!out) failed();
  }
}
