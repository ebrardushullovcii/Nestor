import type { LiveServices } from "../live-services";
import { leftOpen } from "../transcription/phrase-end";
import type { Utterance } from "../transcription/their-phrases";
import type { Intent } from "./question-intent";
import type { Question, questionTopics, Topic } from "./question-topics";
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
  readonly topics: ReturnType<typeof questionTopics>;
  /** Puts a question on a card, or updates the card it is on. */
  readonly put: (question: Question, card: string | undefined) => string;
  readonly read: (speech: Utterance, intent: Intent) => Omit<EarlyCard, "card">;
  /** The words so far are on a card, so nothing else has to show them. */
  readonly onEarly: () => void;
}

/** After this long in a phrase that is still open they have gone on. */
const PAUSE_MS = 1000;

const wordsOf = (text: string) => text.trim().split(/\s+/);
/** The recognizer may change the last word when more follows. */
const NEW_WORDS = 2;

/** What they said after the words the person used, or null. */
function laterThan(used: Utterance | undefined, speech: Utterance) {
  if (used?.utteranceId !== speech.utteranceId) return speech;
  const later = wordsOf(speech.text).slice(wordsOf(used.text).length);
  if (later.length < NEW_WORDS) return null;
  return { ...speech, text: later.join(" "), startedAt: used.heardAt };
}

/**
 * The question shown at their first pause, before it is certain they are done.
 * If they go on, the same card grows. If the person used it meanwhile, only the
 * words that came after it still count.
 */
export function earlyCards(services: LiveServices, deps: Deps) {
  const { image, topics, put } = deps;
  let shown: EarlyCard | undefined;
  let used: Utterance | undefined;
  const of = (speech: Utterance) =>
    shown?.speech.utteranceId === speech.utteranceId ? shown : undefined;
  /** Answered or dismissed while the phrase was still open. */
  function use(id: string) {
    if (shown?.card !== id) return;
    const { question, speech } = shown;
    used = speech;
    shown = undefined;
    return question;
  }
  function withdraw() {
    if (!shown) return;
    const { card, topic } = shown;
    shown = undefined;
    if (topic?.card === card) image.card(topic.speech, card);
    else image.withdraw(card);
  }
  return {
    current: () => shown,
    withdraw,
    show(speech: Utterance, intent: Intent) {
      const sure = !speech.unclear && !speech.mixed && !leftOpen(speech.text);
      if (!sure || isLate(services, speech, PAUSE_MS)) return;
      if (intent.kind === "ignore" || intent.kind === "wait") return;
      const next = deps.read(speech, intent);
      const card = put(next.question, of(speech)?.card ?? next.topic?.card);
      shown = { ...next, card };
      deps.onEarly();
    },
    /** They finished: its card, brought up to date. */
    finish(speech: Utterance, next: Question) {
      const early = of(speech);
      if (!early) return;
      shown = undefined;
      const { question, card } = early;
      const same = question.text === next.text;
      return same && question.visual === next.visual ? card : put(next, card);
    },
    /** It was no question after all, or a person has to look at it first. */
    drop(speech: Utterance) {
      if (of(speech)) withdraw();
    },
    /** Words the person already answered are not asked again. */
    unused: (hear: (speech: Utterance) => void) => (speech: Utterance) => {
      const rest = laterThan(used, speech);
      if (rest) hear(rest);
    },
    sent: (id: string) => {
      const question = use(id);
      if (question) topics.remember(question, undefined, false);
      else topics.sent(id);
    },
    dismiss: (id: string) => {
      use(id);
      topics.dismiss(id);
    },
    clear() {
      shown = used = undefined;
    },
  };
}
