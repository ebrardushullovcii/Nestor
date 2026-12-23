import type { LiveServices } from "../live-services";
import { leftOpen } from "../transcription/phrase-end";
import type { Utterance } from "../transcription/their-phrases";
import type { Intent } from "./question-intent";
import type { Question, Topic } from "./topic-list";
import { isLate } from "./suggestions";
import type { visualQuestion } from "./visual-question";

export interface EarlyCard {
  readonly speech: Utterance;
  readonly question: Question;
  readonly card: string;
  /** The question this one was added to. */
  readonly topic: Topic | null;
}

interface Deps {
  readonly image: ReturnType<typeof visualQuestion>;
  /** Puts a question on a card, or updates the card it is on. */
  readonly put: (question: Question, card: string | undefined) => string;
  readonly read: (speech: Utterance, intent: Intent) => Omit<EarlyCard, "card">;
}

/** After this long in a phrase that is still open they have gone on. */
const PAUSE_MS = 1000;

/** A question of its own, which may have come from Manual without a card. */
const waits = (topic: Topic | null): topic is Topic =>
  !!topic && (!!topic.card || (!topic.sent && !!topic.since));

/**
 * The question shown at their first pause, before it is certain they are done.
 * If they go on, the same card grows.
 */
export function earlyCards(services: LiveServices, deps: Deps) {
  const { image, put } = deps;
  let shown: EarlyCard | undefined;
  const of = (speech: Utterance) =>
    shown?.speech.utteranceId === speech.utteranceId ? shown : undefined;
  function withdraw() {
    if (!shown) return;
    const { card, topic } = shown;
    shown = undefined;
    if (waits(topic)) giveBack(topic, card);
    else image.withdraw(card);
  }
  /** The question this card had before they went on. */
  function giveBack(topic: Topic, card: string) {
    topic.card = image.card(topic.setUp?.behind ?? topic.speech, card);
  }
  function place(
    { question, topic }: Omit<EarlyCard, "card" | "speech">,
    prior?: EarlyCard,
  ) {
    const own = topic?.card;
    if (!prior) return put(question, own);
    if (prior.topic !== topic && waits(prior.topic)) {
      // It is a question of its own after all: the one before keeps its card.
      giveBack(prior.topic, prior.card);
      return put(question, own);
    }
    // One question, one card: the one it was added to can have its own again.
    if (own && own !== prior.card) image.withdraw(prior.card);
    return put(question, own ?? prior.card);
  }
  return {
    current: () => shown,
    show(speech: Utterance, intent: Intent) {
      const sure = !speech.unclear && !speech.mixed && !leftOpen(speech.text);
      if (!sure || isLate(services, speech, PAUSE_MS)) return;
      if (intent.kind === "ignore" || intent.kind === "wait") return;
      const next = deps.read(speech, intent);
      const card = place(next, of(speech));
      shown = { ...next, card };
    },
    /** They finished: its card, brought up to date. */
    finish(speech: Utterance, next: Question, topic: Topic | null) {
      const early = of(speech);
      if (!early) return;
      shown = undefined;
      const { question, card } = early;
      const same = question.text === next.text;
      if (same && question.visual === next.visual) return card;
      return place({ question: next, topic }, early);
    },
    /** It was no question after all, or a person has to look at it first. */
    drop(speech: Utterance) {
      if (of(speech)) withdraw();
    },
    /** Answered or dismissed while they are still in that phrase. */
    take(id: string | undefined) {
      if (!shown || shown.card !== id) return;
      const taken = shown;
      shown = undefined;
      return taken;
    },
    clear() {
      shown = undefined;
    },
  };
}
