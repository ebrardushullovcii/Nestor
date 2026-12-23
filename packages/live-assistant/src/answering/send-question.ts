import type {
  LiveSendSuggestionInput,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import type { AnswerAsk } from "./answer-pipeline";
import type { CurrentQuestion } from "./current-question";
import { pressing, type Asked, type SendDeps } from "./pressed-question";

export class NothingHeard extends Error {
  constructor() {
    super("Nothing to answer yet. Waiting for them to speak.");
  }
}
const OVERTAKEN = "Another question went out first.";

interface Send {
  readonly card?: LiveSuggestion | undefined;
  /** Takes a picture when the question points at one. */
  readonly look?: CurrentQuestion;
  readonly press: () => Asked;
}

async function send(
  { answers, image }: SendDeps,
  ask: AnswerAsk,
  { card, look, press }: Send,
): Promise<LiveTurn> {
  const problem = answers.textProblem();
  if (problem && card?.picture?.state !== "ready") throw new Error(problem);
  const request = image.reserve(card?.id);
  const { accepted, failed } = press();
  let out = false;
  try {
    const whole = await (card?.picture
      ? image.forCard(ask, card.id)
      : look
        ? image.forNow(ask, look, request.signal)
        : ask);
    if (!request.current()) throw new Error(OVERTAKEN);
    return answers.ask(whole, () => {
      out = true;
      accepted();
    });
  } finally {
    request.release();
    if (!out) failed();
  }
}

/** The automatic answer to it is coming: it appears as soon as it can. */
async function onItsWay({ image, sessionId }: SendDeps) {
  const call = sessionId();
  const ready = await image.auto.now();
  if (!ready && call !== sessionId()) throw new Error("The call ended.");
  return ready;
}

/** Sends what they see, and what is being added to it at this moment. */
function answering(deps: SendDeps, pressed: ReturnType<typeof pressing>) {
  const { read } = deps;
  function out(now: CurrentQuestion, sent: () => void) {
    const { speech, card, grown } = now;
    const { text, utteranceId } = speech;
    const update = card?.update;
    const ask = {
      question: text,
      heard: text,
      utteranceId,
      update,
      images: [],
    };
    const press = () => {
      const asked = pressed.ofAll(now);
      return {
        ...asked,
        accepted() {
          sent();
          asked.accepted();
        },
      };
    };
    // Nothing was added, so it goes out as the card it is.
    if (card && !grown)
      return send(
        deps,
        { ...ask, trigger: "suggestion", sentAs: "as_is" },
        { card, press },
      );
    return send(
      deps,
      { ...ask, trigger: "answer_now" },
      { card, look: now, press },
    );
  }
  /** The last one, and if its answer is on screen. */
  let last:
    | { heardAt: string; turn: Promise<LiveTurn>; out: boolean }
    | undefined;

  return async function answerNow(): Promise<LiveTurn> {
    const now = read();
    // Pressed twice is asked once, unless they said more.
    if (last && !last.out && (!now || now.speech.heardAt <= last.heardAt))
      return last.turn;
    if (!now) throw new NothingHeard();
    const { speech, held, grown } = now;
    if (held && !grown) {
      const ready = await onItsWay(deps);
      if (ready) return ready;
      // Meanwhile it was asked some other way.
      if (ready === undefined)
        return last && speech.heardAt <= last.heardAt
          ? last.turn
          : Promise.reject(new Error(OVERTAKEN));
    }
    const turn = out(now, () => (mine.out = true));
    const mine = { heardAt: speech.heardAt, turn, out: false };
    last = mine;
    return turn.finally(() => (mine.out = true));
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
  card: LiveSuggestion,
  all: CurrentQuestion | null,
) => ({
  heard: all?.speech.text ?? card.text,
  press: () => (all ? pressed.ofAll(all) : pressed.ofCard(card)),
});

/** Every way a person sends what was asked. */
export function questionSender(deps: SendDeps) {
  const { suggestions, image, phrase, read } = deps;
  const pressed = pressing(deps);
  const answerNow = answering(deps, pressed);
  return {
    answerNow,
    /** One card. The newest goes out with what is being added to it. */
    async send(input?: LiveSendSuggestionInput) {
      const card = suggestions.find(input?.id);
      if (!card) throw new Error("There is no suggestion to send.");
      const question = input?.question;
      if (question === undefined && read()?.card?.id === card.id)
        return answerNow();
      const { utteranceId, update } = card;
      const { heard, press } = editing(pressed, card, whole(read(), input));
      const text = question ?? heard;
      return send(
        deps,
        {
          trigger: "suggestion",
          question: text,
          heard,
          utteranceId,
          update,
          sentAs: text === heard ? "as_is" : "edited",
          images: [],
        },
        {
          card,
          press,
        },
      );
    },
    /** For a picture that goes out with what they are asking now. */
    reserve(given: string) {
      const now = given ? null : read();
      const request = image.reserve(now?.card?.id);
      const asked = now && pressed.ofAll(now);
      const question = now?.speech.text ?? phrase.justAsked();
      let out = false;
      return {
        ...request,
        question,
        settle: () => {
          out = true;
          asked?.accepted();
          // Its own answer gave way to this picture and put it back.
          const back = suggestions.waiting().find((c) => c.text === question);
          if (back) pressed.ofCard(back).accepted();
        },
        release: () => {
          request.release();
          if (!out) asked?.failed();
        },
      };
    },
  };
}
