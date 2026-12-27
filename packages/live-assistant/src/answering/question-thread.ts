import type { LiveSuggestion } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import { soundsLikeRequest } from "../transcription/phrase-end";
import type { Utterance } from "../transcription/their-phrases";
import type { AutoAnswer } from "./auto-answer";
import type { CurrentQuestion } from "./current-question";
import { questionCards, type Meanings } from "./question-cards";
import { invites, type Intent } from "./question-intent";
import { questionMeaning, type ThreadOptions } from "./question-meaning";
import { combine, cutOff } from "./joined-words";
import { questionTopics, setUpBehind } from "./question-topics";
import type { Question, Topic } from "./topic-list";
import { speechQueue, type Said } from "./speech-queue";

/** What the check will probably say, so the answer can be asked for meanwhile. Nobody sees that unless the check agrees. */
function likely(speech: Utterance, intent: Intent): Intent {
  // A person looks at doubtful words first, whatever the check says.
  const alone = !speech.unclear && !speech.mixed && !speech.rest;
  const kind = alone && invites(speech.text) ? "new" : "ignore";
  return { ...intent, kind };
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
  const unsure = (said: Said) =>
    void words.check(said).then((verdict) => decide(said, verdict));
  /** By then what came before it is decided, the words can be clearer, and an answer can have begun. */
  const decide = (said: Said, verdict?: Intent) =>
    queue.decide(said, () => {
      const known = words.read(said.speech);
      if (words.plain(said.speech, known)) return known;
      return verdict ?? (words.mayCheck() ? null : known);
    });
  function start(said: Said) {
    const { speech } = said;
    const intent = read(said);
    const known = words.plain(speech, intent) || !words.mayCheck();
    if (known) decide(said);
    else unsure(said);
    const asks = known ? intent : likely(speech, intent);
    const answers = automatic(speech) && /new|continue/.test(asks.kind);
    if (answers && !topics.isStopped(speech, words.parent(speech, asks)))
      auto.prepare(words.question(speech, asks), !known);
  }
  const queue = speechQueue({
    start,
    unsure,
    /** Waiting for silence would only delay a card; it can still grow. */
    early(speech, intent) {
      const adds = options
        .press()
        .canGrow(words.question(speech, intent), words.parent(speech, intent));
      if (!automatic(speech) && !manual(speech) && !adds)
        early.show(speech, intent);
    },
    decided: deciding({ topics, words, ...options, ...cards }),
    changed: () => auto.dropEarly(),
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
    manualTurned: cards.manualTurned,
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
  press,
  image,
}: Meanings &
  ReturnType<typeof questionCards> &
  Pick<ThreadOptions, "press" | "image">) {
  /** Manual shows no new card, but one that is there still grows. */
  const place = (next: Question, card: string | undefined, asks: boolean) =>
    manual(next) && !card ? undefined : present(next, card, asks);
  /** A person looks at it first. */
  const doubtful = (speech: Utterance) =>
    !manual(speech) &&
    !speech.rest?.asked &&
    !!(speech.unclear ?? speech.mixed);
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
    if (!waits && press().grow(next, topic)) return early.drop(speech);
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
        sent: !waits && !card && !manual(speech),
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
    if (nothing || waits || alone) {
      early.drop(speech);
      image.auto.dropEarly(speech);
    }
    // It sounded like a question, and only the check said that it is none.
    if (nothing && !manual(speech) && soundsLikeRequest(speech.text))
      image.skipped(combine(speech, intent, null));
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
        topic: way?.topic,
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
    sentAs: topics.sentAs,
    dismiss: (card: LiveSuggestion) => {
      const shown = early.take(card.id);
      // It was their newest question, so what follows isn't about an older one.
      if (shown)
        topics.remember(shown.question, { card: card.id }, shown.topic);
      topics.dismiss(card, (left) => combine(left, words.read(left), null));
    },
  };
}
