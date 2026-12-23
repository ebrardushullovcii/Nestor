import type { LiveSuggestion } from "@nestor/contracts";
import { soundsLikeRequest } from "../transcription/phrase-end";
import type { AnswerPipeline } from "./answer-pipeline";
import type { ComingAnswers } from "./coming-answers";
import type { CurrentQuestion } from "./current-question";
import type { OpenPhrase } from "./open-phrase";
import type { questionThread } from "./question-thread";
import type { Suggestions } from "./suggestions";
import type { visualQuestion } from "./visual-question";

export interface SendDeps {
  readonly answers: AnswerPipeline;
  readonly suggestions: Suggestions;
  readonly image: ReturnType<typeof visualQuestion>;
  readonly thread: ReturnType<typeof questionThread>;
  readonly phrase: OpenPhrase;
  /** What they are asking now. */
  readonly read: () => CurrentQuestion | null;
  /** Until it has all they have said by now. Undefined when it does. */
  readonly caughtUp: () => Promise<void> | undefined;
  readonly coming: ComingAnswers;
  readonly sessionId: () => string;
}

export interface Asked {
  readonly accepted: () => void;
  readonly failed: () => void;
}

/** The newest question on its way, until its press is over. */
function onItsWay() {
  let newest: { text: string; asked: Asked | undefined } | undefined;
  /** Pressed once more: this press has it now, and the one before gives nothing back. */
  function follow(text: string, asked: Asked): Asked {
    if (newest?.text === text) newest.asked = undefined;
    const mine: typeof newest = { text, asked };
    newest = mine;
    const over = () => {
      const { asked } = mine;
      mine.asked = undefined;
      return asked;
    };
    return {
      accepted: () => over()?.accepted(),
      failed: () => over()?.failed(),
    };
  }
  /** For a press with nothing new in it. */
  function takeOver(text: string) {
    const asked = newest?.text === text ? newest.asked : undefined;
    return asked && follow(text, asked);
  }
  return { follow, takeOver };
}

/** It counts as asked once pressed, so more words are new. If it can't go out, it is back. */
export function pressing(deps: SendDeps) {
  const { follow, takeOver } = onItsWay();
  const { suggestions, thread, phrase, image, sessionId } = deps;
  function ofCard(card: LiveSuggestion): Asked {
    const { id, utteranceId = id } = card;
    const early = thread.early();
    const within = early?.card === id ? [early.speech] : [];
    const asked = thread.asked(id);
    phrase.used({ ...card, utteranceId }, within);
    return {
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
    };
    if (card) suggestions.add({ ...card, ...speech }, {}, card.id);
    thread.takeOut(now);
    const asked = thread.asked(card?.id, question);
    phrase.used(speech, within);
    return {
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
        asked.back((again) => image.card(again, card?.id, { passed: false }));
      },
    };
  }
  return {
    takeOver,
    ofCard: (card: LiveSuggestion) => follow(card.text, ofCard(card)),
    ofAll: (now: CurrentQuestion) =>
      follow(
        now.speech.text,
        now.card && !now.grown ? ofCard(now.card) : ofAll(now),
      ),
  };
}
