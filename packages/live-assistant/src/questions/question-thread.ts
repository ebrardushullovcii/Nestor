import type { LiveSuggestion } from "@nestor/contracts";
import { leftOpen, soundsLikeRequest } from "../language/phrase-end";
import { invites, possibleExtension } from "../language/question-intent";
import type { Intent, Question, Topic, Utterance } from "../language/speech";
import type { LiveServices } from "../ports";
import { isLate, isoAt } from "../timing";
import type { AutoAnswer } from "./auto-answer";
import type { CurrentQuestion } from "./current-question";
import { combine, cutOff } from "./joined-words";
import type { questionCards } from "./question-cards";
import { questionMeaning, type ThreadOptions } from "./question-meaning";
import { type Said, speechQueue } from "./speech-queue";
import { questionTopics, setUpBehind } from "./topics";

/** What the check will probably say, so the answer can be asked for meanwhile. Nobody sees that unless the check agrees. */
function likely(speech: Utterance, intent: Intent, pending?: Question): Intent {
  // A person looks at doubtful words first, whatever the check says.
  const alone = !speech.unclear && !speech.mixed && !speech.rest;
  // Prepare a text draft alongside the check only for a likely addition
  // to an unseen question. The check still decides whether it belongs.
  if (
    alone &&
    pending &&
    !pending.visual &&
    !intent.visual &&
    possibleExtension(speech.text)
  )
    return { ...intent, kind: "continue" };
  const kind = alone && invites(speech.text) ? "new" : "ignore";
  return { ...intent, kind };
}

/** Turns what they say into questions: answers in Automatic, cards otherwise. */
export function questionThread(services: LiveServices, options: ThreadOptions) {
  const { auto } = options.cards;
  const topics = questionTopics(services, options.own, options.changed);
  const words = questionMeaning(services, options, topics);
  const placed = placement(services, options, { topics, words });
  const { automatic, manual, early } = placed;

  function read({ speech }: Pick<Said, "speech">) {
    words.sharing.hear(speech.text);
    if (!isLate(services, speech)) options.cards.heard(speech);
    return words.read(speech);
  }
  const unsure = (said: Said) => {
    void words.check(said).then((verdict) => decide(said, verdict));
  };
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
    const asks = known ? intent : likely(speech, intent, auto.waiting());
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
    decided: deciding({ topics, words, ...options, ...placed }),
    changed: () => auto.dropEarly(),
    busy(active) {
      auto.talking(active);
      options.changed();
    },
  });
  return {
    speaking: queue.speaking,
    isSpeaking: queue.isSpeaking,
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
    manualTurned: placed.manualTurned,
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
  cards,
}: Meanings &
  ReturnType<typeof placement> &
  Pick<ThreadOptions, "press" | "cards">) {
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
      cards.auto.dropEarly(speech);
    }
    // It sounded like a question, and only the check said that it is none.
    if (nothing && !manual(speech) && soundsLikeRequest(speech.text))
      cards.skipped(combine(speech, intent, null));
    if (nothing) return;
    if (alone) present(combine(speech, intent, null), undefined, true);
    else keep(speech, intent, { topic, waits });
  };
}

/** What becomes of a question once the person, or Automatic, dealt with it. */
function afterwards(
  { topics, words }: Meanings,
  early: ReturnType<typeof placement>["early"],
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

interface Meanings {
  readonly topics: ReturnType<typeof questionTopics>;
  readonly words: ReturnType<typeof questionMeaning>;
}

/** Where a question goes: answered by itself, or onto a card. */
function placement(
  services: LiveServices,
  options: ThreadOptions,
  { topics, words }: Meanings,
) {
  const { cards } = options;
  const early = earlyCards(services, {
    cards,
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
  /** Never start speculative work on a delayed transcript. Only the final
   * text can still be current, and the screen may have changed by now. */
  const automatic = (speech: Utterance, finalText = false) =>
    cards.automatic() &&
    since(speech) &&
    (!isLate(services, speech) || (finalText && options.stillCurrent(speech)));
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
    cards.card(
      isLate(services, question) ? { ...question, visual: false } : question,
      card,
    );

  /** Onto a card, which also takes the place of an answer nobody has seen. */
  function put(question: Question, card: string | undefined) {
    const { next, over } = cards.auto.instead(question);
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
    if (!unclear && !mixed && !asks && automatic(next, !next.visual)) {
      // The answer takes the card's place, for a question the person has seen.
      if (card) cards.withdraw(card);
      cards.auto.accept(card ? { ...next, seen: true } : next);
      return undefined;
    }
    return put(next, card);
  }
  return { automatic, manual, manualTurned, early, present };
}

interface EarlyCard {
  readonly speech: Utterance;
  readonly question: Question;
  readonly card: string;
  /** The question this one was added to. */
  readonly topic: Topic | null;
}

interface Deps {
  readonly cards: ReturnType<typeof questionCards>;
  /** Puts a question on a card, or updates the card it is on. */
  readonly put: (question: Question, card: string | undefined) => string;
  readonly read: (speech: Utterance, intent: Intent) => Omit<EarlyCard, "card">;
}

/** After this long in a phrase that is still open they have gone on. */
const PAUSE_MS = 1000;

const waits = (topic: Topic | null): topic is Topic => !!topic?.card;

/**
 * The question shown at their first pause, before it is certain they are done.
 * If they go on, the same card grows.
 */
function earlyCards(services: LiveServices, deps: Deps) {
  const { cards, put } = deps;
  let shown: EarlyCard | undefined;
  const of = (speech: Utterance) =>
    shown?.speech.utteranceId === speech.utteranceId ? shown : undefined;
  function withdraw() {
    if (!shown) return;
    const { card, topic } = shown;
    shown = undefined;
    if (waits(topic)) giveBack(topic, card);
    else cards.withdraw(card);
  }
  /** The question this card had before they went on. */
  function giveBack(topic: Topic, card: string) {
    topic.card = cards.card(topic.setUp?.behind ?? topic.speech, card);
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
    if (own && own !== prior.card) cards.withdraw(prior.card);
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
