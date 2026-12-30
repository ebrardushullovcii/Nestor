import type { LiveSuggestion } from "@nestor/contracts";
import type { AnswerPipeline } from "../answers/answer-pipeline";
import type { ComingAnswers, Press } from "../answers/coming-answers";
import { hasQuestion } from "../language/compare-words";
import { soundsLikeRequest } from "../language/phrase-end";
import type { Topic, Utterance } from "../language/speech";
import type { CurrentQuestion } from "./current-question";
import type { OpenPhrase } from "./open-phrase";
import type { questionCards } from "./question-cards";
import type { questionThread } from "./question-thread";
import type { Suggestions } from "./suggestions";

export interface SendDeps {
  readonly answers: AnswerPipeline;
  readonly suggestions: Suggestions;
  readonly cards: ReturnType<typeof questionCards>;
  readonly thread: ReturnType<typeof questionThread>;
  readonly phrase: OpenPhrase;
  /** What they are asking now. */
  readonly read: () => CurrentQuestion | null;
  /** Until it has all they have said by now. Undefined when it does. */
  readonly caughtUp: () => Promise<void> | undefined;
  readonly coming: ComingAnswers;
  readonly sessionId: () => string;
  /** Neither paused nor ending. */
  readonly awake: () => boolean;
}

export interface Asked {
  readonly accepted: () => void;
  readonly failed: () => void;
  /** The question it is, whatever words that has by then. */
  readonly topic: Topic | undefined;
}

type Words = Pick<Utterance, "text" | "heardAt">;
/** What a press asks, and what is given back unless its answer appears. */
interface Pressed {
  readonly press: Press;
  readonly words: Words;
  asked: Asked | undefined;
  readonly topic: Topic | undefined;
}

/** The newest question that a press sent: the only place that remembers it. */
function onItsWay({ answers }: Pick<SendDeps, "answers">) {
  let newest: Pressed | undefined;
  /** Pressed once more: this press has it now, and the one before gives nothing back. */
  function follow(press: Press, words: Words, asked: Asked): Asked {
    if (newest?.words.text === words.text) newest.asked = undefined;
    const mine: Pressed = { press, words, asked, topic: asked.topic };
    newest = mine;
    const over = () => {
      const { asked } = mine;
      mine.asked = undefined;
      return asked;
    };
    return {
      topic: asked.topic,
      accepted: () => over()?.accepted(),
      failed: () => over()?.failed(),
    };
  }
  /** For a press with nothing new in it. */
  function takeOver(press: Press, text: string) {
    if (newest?.words.text !== text || !newest.asked) return undefined;
    return follow(press, newest.words, newest.asked);
  }
  /** Pressed twice is asked once, unless they said more, or it is `one` they chose. */
  function twice(now: Words | undefined, one: boolean) {
    if (!newest?.asked || newest.press.picture) return undefined;
    const { words, press } = newest;
    const same =
      !now ||
      (one ? hasQuestion(words.text, now.text) : now.heardAt <= words.heardAt);
    return same ? press : undefined;
  }
  /** The answer to this question was pressed for: does it still wait, so that it takes what they add, or has it begun? */
  function pressedFor(topic: Topic) {
    if (newest?.topic !== topic) return undefined;
    const { id, grown } = newest.press;
    return !grown && answers.waiting(id) ? "waiting" : "begun";
  }
  /** The press that takes these words too: its answer has not begun, and it never began anew. */
  function growing(topic: Topic) {
    if (newest?.topic !== topic || newest.press.grown) return undefined;
    const { press, words } = newest;
    const ask = answers.waiting(press.id);
    // An edited question is no longer what they said.
    return ask?.question === words.text ? { ask, at: press.at } : undefined;
  }
  /** For a press that has to wait: what another one sent of it meanwhile. */
  function meanwhile() {
    const before = newest;
    return ({ text }: Words) =>
      newest !== before && newest && hasQuestion(newest.words.text, text)
        ? newest.press.turn
        : undefined;
  }
  return { follow, takeOver, twice, meanwhile, pressedFor, growing };
}

/** It counts as asked once pressed, so more words are new. If it can't go out, it is back. */
export function pressing(deps: SendDeps) {
  const { follow, ...onWay } = onItsWay(deps);
  const { suggestions, thread, phrase, cards, sessionId } = deps;
  function ofCard(card: LiveSuggestion): Asked {
    const { id, utteranceId = id } = card;
    const early = thread.early();
    const within = early?.card === id ? [early.speech] : [];
    const asked = thread.asked(id);
    phrase.used({ ...card, utteranceId }, within);
    return {
      topic: asked.topic,
      accepted() {
        asked.accepted();
        suggestions.answered(card, asked.followed() ? undefined : id);
        suggestions.passBefore(card);
      },
      failed() {
        if (suggestions.find(id)) asked.back(() => id);
      },
    };
  }
  function ofAll(now: CurrentQuestion): Asked {
    const { speech, visual, scope, card, held, within } = now;
    const call = sessionId();
    const question = {
      ...speech,
      visual,
      scope,
      plain: soundsLikeRequest(speech.text),
      continued: false,
      // Their earlier words went out already.
      update: !!speech.rest?.asked || !!(card ?? held)?.update,
      ...(speech.rest ? { behind: speech.rest.after } : {}),
    };
    if (card) suggestions.add({ ...card, ...speech }, {}, card.id);
    thread.takeOut(now);
    const asked = thread.asked(card?.id, question);
    phrase.used(speech, within);
    return {
      topic: asked.topic,
      accepted() {
        asked.accepted();
        suggestions.answered(speech, asked.followed() ? undefined : card?.id);
        suggestions.passBefore(speech);
      },
      failed() {
        if (call !== sessionId()) return;
        // Dismissed, or sent another way, in the meantime.
        if (card && !suggestions.find(card.id)) return;
        // Just asked for, so it waits in front however long ago they said it.
        asked.back((again) => cards.card(again, card?.id, { passed: false }));
      },
    };
  }
  return {
    ...onWay,
    usedClip(heardAt: string | undefined) {
      const now = deps.read();
      if (now && now.speech.heardAt === heardAt) ofAll(now).accepted();
    },
    /** In Manual it is on no card. As after a press that couldn't go out, it is now. */
    toCard: (now: CurrentQuestion) => ofAll(now).failed(),
    ofCard: (press: Press, card: LiveSuggestion) =>
      follow(press, card, ofCard(card)),
    ofAll: (press: Press, now: CurrentQuestion) =>
      follow(
        press,
        now.speech,
        now.card && !now.grown ? ofCard(now.card) : ofAll(now),
      ),
  };
}
