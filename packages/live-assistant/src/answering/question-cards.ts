import { isoAt, type LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import { earlyCards, type EarlyCard } from "./early-cards";
import type { questionMeaning, ThreadOptions } from "./question-meaning";
import type { questionTopics } from "./question-topics";
import { isLate } from "./suggestions";
import type { Question } from "./topic-list";

export interface Meanings {
  readonly topics: ReturnType<typeof questionTopics>;
  readonly words: ReturnType<typeof questionMeaning>;
}

/** Where a question goes: answered by itself, or onto a card. */
export function questionCards(
  services: LiveServices,
  options: ThreadOptions,
  { topics, words }: Meanings,
) {
  const { image } = options;
  const early = earlyCards(services, {
    image,
    put,
    read: (speech, intent): Omit<EarlyCard, "card"> => {
      const topic = words.parent(speech, intent);
      return { speech, topic, question: words.joined(speech, intent, topic) };
    },
  });

  let turned = "";
  /** Said since Manual was chosen, or since they left it. */
  const since = ({ heardAt }: Utterance) => heardAt >= turned;
  /** What came before Manual still gets its card. */
  const manual = (speech: Utterance) =>
    services.settings().questions.mode === "manual" && since(speech);
  /** Nothing goes out for words from a while ago, or from Manual. */
  const automatic = (speech: Utterance) =>
    image.automatic() && !isLate(services, speech) && since(speech);
  /** Manual shows its question on no card, every other mode only on one. */
  function manualTurned() {
    turned = isoAt(services.clock());
    // No new check begins. One that has begun still says what its words are.
    if (services.settings().questions.mode === "manual") return words.stop();
    const topic = topics.waiting(services.clock());
    if (!topic?.since || topic.card) return;
    topic.card = show(topic.setUp?.behind ?? topic.speech);
  }
  /** No picture is taken for words from a while ago. */
  const show = (question: Question, card?: string) =>
    image.card(
      isLate(services, question) ? { ...question, visual: false } : question,
      card,
    );

  /** Onto a card, which also takes the place of an answer nobody has seen. */
  function put(question: Question, card: string | undefined) {
    const { next, over } = image.auto.instead(question);
    const id = show(next, card);
    if (isLate(services, next)) return id;
    if (over) topics.restore(over, id);
    void words.look(id, next);
    return id;
  }
  /** `asks`: only when the person does. */
  function present(next: Question, card: string | undefined, asks: boolean) {
    const { unclear, mixed } = next;
    // Maybe another language or two voices at once: a person looks first.
    if (automatic(next) && !unclear && !mixed && !asks) {
      // The answer takes the card's place, for a question the person has seen.
      if (card) image.withdraw(card);
      image.auto.accept(card ? { ...next, plain: true } : next);
      return undefined;
    }
    return put(next, card);
  }
  return { automatic, manual, manualTurned, early, present };
}
