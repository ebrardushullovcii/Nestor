import type { LiveSuggestion } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import type { AutoAnswer } from "./auto-answer";
import type { CurrentQuestion } from "./current-question";
import { earlyCards, type EarlyCard } from "./early-cards";
import type { Intent } from "./question-intent";
import { questionMeaning, type ThreadOptions } from "./question-meaning";
import { combine, cutOff } from "./joined-words";
import { questionTopics, setUpBehind } from "./question-topics";
import type { Question, Topic } from "./topic-list";
import { speechQueue, type Said } from "./speech-queue";
import { isLate } from "./suggestions";

interface Meanings {
  readonly topics: ReturnType<typeof questionTopics>;
  readonly words: ReturnType<typeof questionMeaning>;
}

/** Turns what they say into questions: answers in Automatic, cards otherwise. */
export function questionThread(services: LiveServices, options: ThreadOptions) {
  const { auto } = options.image;
  const topics = questionTopics(services, options.own, options.changed);
  const words = questionMeaning(services, options, topics);
  const cards = questionCards(services, options, { topics, words });
  const { automatic, manual, early } = cards;

  function read({ speech }: Pick<Said, "speech">) {
    words.sharing.hear(speech.text);
    options.image.heard(speech);
    return words.read(speech);
  }
  function start(said: Said) {
    const { speech } = said;
    const intent = read(said);
    // By then what came before it is decided, and the words can be clearer.
    const decide = (verdict: Intent) =>
      queue.decide(said, () => {
        const known = words.read(said.speech);
        return words.plain(said.speech, known) ? known : verdict;
      });
    if (!words.plain(speech, intent) && words.mayCheck())
      return void words.check(said).then(decide);
    decide(intent);
    const answers = automatic(speech) && /new|continue/.test(intent.kind);
    if (answers && !topics.isStopped(speech, words.parent(speech, intent)))
      auto.prepare(words.question(speech, intent));
  }
  const queue = speechQueue({
    start,
    /** Waiting for silence would only delay a card; it can still grow. */
    early(speech, intent) {
      const adds = options.press().canGrow(words.question(speech, intent));
      if (!automatic(speech) && !manual() && !adds) early.show(speech, intent);
    },
    decided: deciding({
      topics,
      words,
      grow: (next) => options.press().grow(next),
      ...cards,
    }),
    changed: auto.dropEarly,
    busy(active) {
      auto.talking(active);
      options.changed();
    },
  });
  return {
    speaking: queue.speaking,
    settled: queue.settled,
    finished: (speech: Utterance) => {
      queue.finished(speech);
      // What they said before it can still be at the check.
      auto.expect();
    },
    opens: words.opens,
    adds: words.adds,
    early: early.current,
    held: auto.unseen,
    waiting: () => topics.waiting(services.clock()),
    said: queue.said,
    cut: queue.cut,
    /** Nothing said before it goes to a check any more. */
    toManual: () => {
      queue.hurry(words.read);
      words.stop();
    },
    takeOut: ({ held }: Pick<CurrentQuestion, "held">) => {
      if (held) auto.taken(held);
      else auto.dropEarly();
    },
    ...afterwards({ topics, words }, early, auto),
    reset() {
      queue.clear();
      auto.clear();
      words.stop();
      early.clear();
      topics.clear();
    },
  };
}

/** What becomes of words once it is known what they mean. */
function deciding({
  topics,
  words,
  early,
  manual,
  present,
  grow,
}: Meanings &
  ReturnType<typeof questionCards> & {
    /** False when no press can take it any more. */
    readonly grow: (next: Question) => boolean;
  }) {
  /** Manual shows no new card, but one that is there still grows. */
  const place = (next: Question, card: string | undefined, asks: boolean) =>
    manual() && !card ? undefined : present(next, card, asks);
  /** A person looks at it first. */
  const doubtful = ({ unclear, mixed, rest }: Utterance) =>
    !manual() && !rest?.asked && !!(unclear ?? mixed);
  /** What it belongs to. The person sees what they don't need of a set-up. */
  function parent(speech: Utterance, intent: Intent) {
    const topic = words.parent(speech, intent);
    if (!doubtful(speech)) return topic;
    // Apart from a question, which it could spoil.
    const waiting = topic ?? topics.recent(speech);
    return waiting && !waiting.since && intent.kind !== "wait" ? waiting : null;
  }
  function keep(
    speech: Utterance,
    intent: Intent,
    { topic, waits }: { topic: Topic | null; waits: boolean },
  ) {
    const next = words.joined(speech, intent, topic);
    // Its press asks all of it now, and keeps it.
    if (!waits && grow(next)) return early.drop(speech);
    const stopped = topics.isStopped(speech, topic);
    const card = waits
      ? topic?.card
      : (early.finish(speech, next, topic) ??
        place(next, topic?.card, stopped));
    topics.remember(
      next,
      {
        card,
        stopped,
        sent: !waits && !card && !manual(),
        incomplete: intent.kind === "wait",
        setUp: setUpBehind(topic, speech, intent),
      },
      topic,
    );
  }
  return (speech: Utterance, intent: Intent) => {
    const nothing = intent.kind === "ignore";
    const waits = cutOff(intent, speech);
    const topic = parent(speech, intent);
    const alone = !topic && doubtful(speech);
    if (nothing || waits || alone) early.drop(speech);
    if (nothing) return;
    if (alone) present(combine(speech, intent, null), undefined, true);
    else keep(speech, intent, { topic, waits });
  };
}

/** What becomes of a question once the person, or Automatic, dealt with it. */
function afterwards(
  { topics, words }: Meanings,
  early: ReturnType<typeof questionCards>["early"],
  auto: Pick<AutoAnswer, "wentOut">,
) {
  return {
    /** The automatic answer became a card for the person to send. */
    toCard: topics.restore,
    stopped: topics.stopped,
    addsToStopped: topics.addsToStopped,
    /** It went out: what follows belongs to that answer. */
    asked: (card: string | undefined, whole?: Question) => {
      const shown = early.take(card);
      const question = whole ?? shown?.question ?? topics.on(card);
      const way = question && topics.asked(question, card);
      if (question) auto.wentOut(question);
      /** They went on, which shows before it is decided. */
      const grown = () => !!way && early.current()?.topic === way.topic;
      return {
        accepted: () => way?.accepted(),
        /** It couldn't go out, so it is on a card again. */
        back: (put: (question: Question) => string) => {
          const waits = way?.back();
          // Its card has it already, with what they added.
          if (!way || !waits || grown()) return;
          waits.card = put(waits.incomplete ? way.topic.speech : waits.speech);
        },
        followed: () => grown() || !!way?.followed(),
      };
    },
    completed: topics.completed,
    dismiss: (card: LiveSuggestion) => {
      const shown = early.take(card.id);
      // It was their newest question, so what follows isn't about an older one.
      if (shown)
        topics.remember(shown.question, { card: card.id }, shown.topic);
      topics.dismiss(card, (left) => combine(left, words.read(left), null));
    },
  };
}

/** Where a question goes: answered by itself, or onto a card. */
function questionCards(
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

  const manual = () => services.settings().questions.mode === "manual";
  /** Nothing goes out, and no picture is taken, for words from a while ago. */
  const automatic = (speech: Utterance) =>
    image.automatic() && !isLate(services, speech);

  /** Onto a card, which also takes the place of an answer nobody has seen. */
  function put(question: Question, card: string | undefined) {
    const { next, over } = image.auto.instead(question);
    if (isLate(services, next))
      return image.card({ ...next, visual: false }, card);
    const id = image.card(next, card);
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
  return { automatic, manual, early, present };
}
