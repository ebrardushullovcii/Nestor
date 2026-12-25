import type {
  LiveSendSuggestionInput,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import type { Utterance } from "../transcription/their-phrases";
import type { AnswerAsk } from "./answer-pipeline";
import type { CurrentQuestion } from "./current-question";
import type { Press } from "./coming-answers";
import { pressing, type SendDeps } from "./pressed-question";
import type { Question } from "./topic-list";
import { askOf, OVERTAKEN, sendOut } from "./send-out";
import { addedWords } from "./added-words";
import { untilStopped } from "./until-stopped";
import { hasQuestion } from "./same-question";

export class NothingHeard extends Error {
  constructor() {
    super("Nothing new to answer yet. Waiting for them to speak.");
  }
}
/** The AI has it already, so its answer appears as soon as it can. */
async function onItsWay(
  { image, sessionId }: SendDeps,
  { held, grown }: CurrentQuestion,
) {
  if (!held || grown || !image.auto.asked()) return null;
  const call = sessionId();
  const ready = await image.auto.now();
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
const heardIn = ({ text = "", utteranceId }: Partial<Utterance> = {}) => ({
  question: text,
  heard: text,
  ...(text && utteranceId ? { utteranceId } : {}),
});

/** With nothing else to answer, the card they dismissed last is back. */
function dismissedLast({ read, coming, answers, ...from }: SendDeps) {
  if (read() || coming.list().length || answers.writing()) return;
  const card = from.phrase.slipped();
  return card && from.image.card(card, undefined, { passed: false });
}

/** What they ask now, put on a card when it is on none. */
function onCard({ read }: SendDeps, pressed: ReturnType<typeof pressing>) {
  const now = read();
  if (now && !now.card && !now.held) pressed.toCard(now);
  return read()?.card?.id ?? null;
}

/** Every way a person sends what was asked. */
export function questionSender(deps: SendDeps) {
  const { suggestions, image, phrase, thread, read, coming } = deps;
  const pressed = pressing(deps);
  const answer = answering(deps, pressed);
  /** One card, as it is shown. The newest goes out with what is being added to it. */
  function sendCard(input: LiveSendSuggestionInput | undefined, press: Press) {
    const card = suggestions.find(input?.id);
    if (!card) throw new Error("There is no suggestion to send.");
    const question = input?.question;
    if (question === undefined && read()?.card?.id === card.id)
      return answer(press, { one: true });
    const { utteranceId, update } = card;
    const { heard, take } = editing(
      pressed,
      { card, press },
      whole(read(), input),
    );
    const text = question ?? heard;
    const ask: AnswerAsk = {
      trigger: "suggestion",
      question: text,
      heard,
      utteranceId,
      update,
      sentAs: text === heard ? "as_is" : "edited",
      images: [],
    };
    return sendOut(deps, ask, { card, take, press });
  }
  return {
    ...addedWords(deps, pressed),
    answerNow: () =>
      coming.press((press) =>
        onceRead(deps, press, () => {
          const id = dismissedLast(deps);
          return id ? sendCard({ id }, press) : answer(press);
        }),
      ),
    /** Try again: with what was added to that question by now. Null when it goes as it was: another one is asked now, the person wrote it, or it had a picture, which was of that question. */
    again: ({ seq, question, heard, ...turn }: LiveTurn) => {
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
      const request = image.reserve(now?.card?.id);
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
