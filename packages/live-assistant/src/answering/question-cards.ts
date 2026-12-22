import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import { earlyCards, type EarlyCard } from "./early-cards";
import type { questionMeaning, ThreadOptions } from "./question-meaning";
import type { Question, questionTopics } from "./question-topics";
import { isLate } from "./suggestions";

/** Where a question goes: answered by itself, or onto a card. */
export function questionCards(
  services: LiveServices,
  options: ThreadOptions,
  {
    topics,
    words,
  }: {
    topics: ReturnType<typeof questionTopics>;
    words: ReturnType<typeof questionMeaning>;
  },
) {
  const { image } = options;
  const early = earlyCards(services, {
    image,
    topics,
    put,
    onEarly: options.onEarly,
    read: (speech, intent): Omit<EarlyCard, "card"> => {
      const topic = words.parent(speech, intent);
      return { speech, topic, question: words.joined(speech, intent, topic) };
    },
  });

  /** Nothing goes out, and no picture is taken, for words from a while ago. */
  const automatic = (speech: Utterance) =>
    image.automatic() && !isLate(services, speech);

  function put(next: Question, card: string | undefined) {
    const id = image.card(next, card);
    void words.look(id, next, options);
    return id;
  }
  function present(next: Question, card: string | undefined) {
    const { unclear, mixed } = next;
    // Maybe another language or two voices at once: a person looks first.
    if (automatic(next) && !unclear && !mixed) {
      image.auto.accept(next);
      return undefined;
    }
    if (isLate(services, next))
      return image.card({ ...next, visual: false }, card);
    return put(next, card);
  }
  return { automatic, early, present };
}
