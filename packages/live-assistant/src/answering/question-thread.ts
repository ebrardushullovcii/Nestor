import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import { questionCards } from "./question-cards";
import { pendingPreview } from "./question-cues";
import type { Intent } from "./question-intent";
import { questionMeaning, type ThreadOptions } from "./question-meaning";
import { combine, completed, questionTopics } from "./question-topics";
import { speechQueue, type Said } from "./speech-queue";

/** Turns what they say into questions: answers in Automatic, cards otherwise. */
export function questionThread(services: LiveServices, options: ThreadOptions) {
  const { image } = options;
  const { auto } = image;
  const preview = pendingPreview(services);
  const topics = questionTopics(options.own);
  const words = questionMeaning(services, auto, topics);
  const { automatic, early, present } = questionCards(services, options, {
    topics,
    words,
  });

  function start(said: Said) {
    const { speech } = said;
    words.sharing.hear(speech.text);
    image.heard(speech);
    const intent = words.read(speech);
    if (
      !words.plain(speech, intent) &&
      services.settings().questions.checkUnclear === "on"
    )
      return void words
        .check(said, options)
        .then((verdict) => queue.decide(said, verdict));
    queue.decide(said, intent);
    if (automatic(speech) && /new|continue/.test(intent.kind))
      auto.prepare(words.question(speech, intent));
  }
  function decided(speech: Utterance, intent: Intent) {
    preview.finish(speech);
    const { unclear, mixed } = speech;
    if (/ignore|wait/.test(intent.kind) || unclear || mixed) early.drop(speech);
    if (intent.kind === "ignore") return;
    // Kept apart, where it can't spoil the question before it.
    if (unclear || mixed)
      return void present(combine(speech, intent, null), undefined);
    const topic = words.parent(speech, intent);
    const next = words.joined(speech, intent, topic);
    if (intent.kind === "wait") {
      preview.start(next);
      return topics.remember(next, undefined, true);
    }
    const card = early.finish(speech, next) ?? present(next, topic?.card);
    topics.remember(next, card, false);
  }
  const queue = speechQueue({
    start,
    /** Waiting for silence would only delay a card; it can still grow. */
    early(speech, intent) {
      if (!automatic(speech)) early.show(speech, intent);
    },
    decided,
    changed: auto.dropEarly,
    undecided: preview.start,
    busy: auto.talking,
  });
  const clear = () => {
    preview.clear();
    queue.clear();
    auto.clear();
  };
  return {
    speaking: queue.speaking,
    settled: early.unused(queue.settled),
    finished: early.unused(queue.finished),
    early: early.current,
    withdraw: early.withdraw,
    pending: preview.read,
    pendingSpeech: () => preview.speech() ?? queue.last() ?? auto.waiting(),
    complete: (speech: Utterance | null) =>
      speech && completed(speech, topics.recent(speech)),
    invalidate: clear,
    /** The automatic answer became a card for the person to send. */
    asked: topics.restore,
    sent: early.sent,
    dismiss: early.dismiss,
    reset: () => {
      clear();
      early.clear();
      topics.clear();
    },
  };
}
