import type {
  LiveSendSuggestionInput,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import type { Utterance } from "../transcription/their-phrases";
import { holds } from "./asked-words";
import type { AnswerAsk } from "./answer-pipeline";
import type { CurrentQuestion } from "./current-question";
import type { Press } from "./coming-answers";
import { pressing, type SendDeps } from "./pressed-question";
import type { Question } from "./topic-list";
import { OVERTAKEN, sendOut } from "./send-out";

export class NothingHeard extends Error {
  constructor() {
    super("Nothing to answer yet. Waiting for them to speak.");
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

/** The question they see, as it goes to the AI. */
function askOf({ speech, card, grown }: CurrentQuestion): AnswerAsk {
  const { text, utteranceId } = speech;
  return {
    // Nothing was added, so it goes out as the card it is.
    ...(card && !grown
      ? { trigger: "suggestion", sentAs: "as_is" }
      : { trigger: "answer_now" }),
    question: text,
    heard: text,
    utteranceId,
    update: card?.update,
    images: [],
  };
}

/** Sends what they see, and what is being added to it at this moment. */
function answering(deps: SendDeps, pressed: ReturnType<typeof pressing>) {
  const { read, answers } = deps;
  /** There is no newer question than the one being answered. */
  function onScreen() {
    const turn = answers.writing();
    if (!turn) throw new NothingHeard();
    return (turn.quiet ? answers.again(turn.id) : null) ?? turn;
  }
  function out(now: CurrentQuestion, press: Press) {
    const { card, grown } = now;
    const take = () => pressed.ofAll(now);
    const look = card && !grown ? undefined : now;
    return sendOut(deps, askOf(now), { card, look, take, press });
  }
  /** The last one, and if its answer is on screen. */
  let last:
    | { asked: Utterance; turn: Promise<LiveTurn>; out: boolean }
    | undefined;
  /** Pressed twice is asked once, unless they said more, or it is `one` they chose. */
  function twice(now: CurrentQuestion | null, one: boolean) {
    if (!last || last.out) return undefined;
    const same =
      !now ||
      (one
        ? last.asked.text.includes(now.speech.text)
        : now.speech.heardAt <= last.asked.heardAt);
    return same ? last.turn : undefined;
  }

  async function answer(press: Press, one = false): Promise<LiveTurn> {
    const now = read();
    const before = twice(now, one);
    if (before) return before;
    if (!now) return onScreen();
    const ready = await onItsWay(deps, now);
    if (ready?.turn) {
      press.shown();
      return ready.turn;
    }
    // They can have added to it meanwhile.
    const all = ready ? grownTo(now, ready.question) : now;
    const { speech } = all;
    // Meanwhile it was asked by another press, or some other way.
    if (ready !== null && last?.asked.text.includes(speech.text))
      return last.turn;
    if (ready === undefined) throw new Error(OVERTAKEN);
    const shown = () => {
      mine.out = true;
      press.shown();
    };
    const turn = out(all, { ...press, shown });
    const mine = { asked: speech, turn, out: false };
    last = mine;
    return turn.finally(() => (mine.out = true));
  }
  return { send: answer, twice };
}

/** All they see, when the edit began with those words. */
const whole = (
  now: CurrentQuestion | null,
  { id, heard }: Partial<LiveSendSuggestionInput> = {},
) => (now?.card?.id === id && now?.speech.text === heard ? now : null);

/** The words an edit is of, which are asked with it. */
const editing = (
  pressed: ReturnType<typeof pressing>,
  card: LiveSuggestion,
  all: CurrentQuestion | null,
) => ({
  heard: all?.speech.text ?? card.text,
  take: () => (all ? pressed.ofAll(all) : pressed.ofCard(card)),
});

/** What they had said by the press goes along, also when it is read a moment later. */
async function onceRead(
  { read, caughtUp, sessionId, coming }: SendDeps,
  { id }: Press,
  answer: () => Promise<LiveTurn>,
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
    await unread;
    if (call !== sessionId()) throw new Error("The call ended.");
    // Answered by itself, or dismissed, in the meantime.
    return before && !read() ? null : await answer();
  } finally {
    hide?.();
  }
}

/** Every way a person sends what was asked. */
export function questionSender(deps: SendDeps) {
  const { suggestions, image, phrase, read, coming } = deps;
  const pressed = pressing(deps);
  const answer = answering(deps, pressed);
  /** One card, as it is shown. The newest goes out with what is being added to it. */
  function sendCard(input: LiveSendSuggestionInput | undefined, press: Press) {
    const card = suggestions.find(input?.id);
    if (!card) throw new Error("There is no suggestion to send.");
    const question = input?.question;
    if (question === undefined && read()?.card?.id === card.id)
      return answer.send(press, true);
    const { utteranceId, update } = card;
    const { heard, take } = editing(pressed, card, whole(read(), input));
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
    answerNow: () =>
      coming.press((press) => onceRead(deps, press, () => answer.send(press))),
    /** Try again: with what was added to that question by now. Null when it goes as it was: another one is asked now, the person wrote it, or it had a picture, which was of that question. */
    again: ({ utteranceId, question, sentAs, attachments }: LiveTurn) => {
      const asItWas = sentAs === "edited" || attachments.length > 0;
      const now = asItWas ? undefined : read()?.speech;
      const same =
        now &&
        (now.text.includes(question) ||
          (now.utteranceId === utteranceId && holds(now.text, question)));
      return same ? coming.press((press) => answer.send(press, true)) : null;
    },
    /** Pressing Answer now is the same press once more. */
    repeats: (now: CurrentQuestion) => !!answer.twice(now, false),
    send: (input?: LiveSendSuggestionInput) =>
      coming.press(async (press) => sendCard(input, press)),
    /** For a picture that goes out with what they are asking now. */
    reserve(given: string) {
      const now = given ? null : read();
      const request = image.reserve(now?.card?.id);
      const question = now?.speech.text ?? phrase.justAsked();
      const asked = now
        ? pressed.ofAll(now)
        : given
          ? undefined
          : pressed.takeOver(question);
      return {
        ...request,
        card: now?.card?.id,
        question,
        settle: () => asked?.accepted(),
        release: () => {
          request.release();
          asked?.failed();
        },
      };
    },
  };
}
