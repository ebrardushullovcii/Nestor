import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveServices } from "../live-services";
import type { OwnSpeech } from "../transcription/own-speech";
import type { Utterance } from "../transcription/utterance-grouper";
import type { AutoAnswer } from "./auto-answer";
import type { visualQuestion } from "./visual-question";
import { speechQueue, type Said } from "./speech-queue";
import { pendingPreview, shareCue } from "./question-cues";
import {
  classify,
  fallbackIntent,
  plainRequest,
  type Intent,
} from "./question-intent";
import { isLate } from "./suggestions";
import { soundsLikeRequest } from "../transcription/phrase-end";
import {
  belongs,
  combine,
  completed,
  questionTopics,
  type Question,
  type Topic,
} from "./question-topics";

interface Options {
  readonly model: () => LiveAnswerModel | null;
  readonly sessionId: () => string;
  readonly image: ReturnType<typeof visualQuestion>;
  readonly own: OwnSpeech;
}

// A slow check leaves the local cues to decide. It never shares its time with
// anything a person can set.
const CHECK_MS = 4000;

/** What their words mean next to what they said before. */
function meaning(
  services: LiveServices,
  auto: AutoAnswer,
  topics: ReturnType<typeof questionTopics>,
) {
  const sharing = shareCue(services);
  /** What this belongs to, counting what is still being answered. */
  function parent(speech: Utterance, intent: Intent) {
    const topic = topics.recent(speech);
    if (!topic) return null;
    const answering = topics.answering(topic, speech);
    // Two questions before either is answered go out as one.
    const both = !answering && topic.sent && auto.waiting();
    return both || belongs(topic, speech, { ...intent, answering })
      ? topic
      : null;
  }
  /** The Background model reads the words and the question before them. */
  function check(
    { speech, signal }: Pick<Said, "speech" | "signal">,
    { model, sessionId }: Options,
  ) {
    const topic = topics.recent(speech);
    const input = {
      timeoutMs: CHECK_MS,
      previous: topic?.speech ?? null,
      incomplete: topic?.incomplete ?? false,
      answering: !!topic && topics.answering(topic, speech),
      sharing: sharing.active(),
      speech,
      sessionId: sessionId(),
    };
    return classify(model(), input, signal);
  }
  /** Only the check can tell that "what does it print?" means their screen. */
  async function look(card: string, next: Question, options: Options) {
    const { image } = options;
    if (next.visual || !sharing.active() || !image.canLook()) return;
    const signal = AbortSignal.timeout(CHECK_MS);
    const { visual } = await check({ speech: next, signal }, options);
    if (visual) image.attach(card, { ...next, visual });
  }
  return {
    sharing,
    parent,
    check,
    look,
    read: (speech: Utterance): Intent => {
      const topic = topics.recent(speech);
      // Whether it changes what they are answering takes more than its first words.
      const answering = !!topic && topics.answering(topic, speech);
      const previous = answering ? null : (topic?.speech ?? null);
      const intent = fallbackIntent(previous, speech, {
        incomplete: !!topic?.incomplete || auto.unfinished(),
        sharing: sharing.active(),
      });
      // "We have a bug. What would you check?" is whole without the one before.
      const alone =
        intent.kind === "continue" &&
        soundsLikeRequest(speech.text) &&
        !parent(speech, intent);
      return alone ? { ...intent, kind: "new" } : intent;
    },
    /** A request, or the rest of one still open: no check has to confirm it. */
    plain: (speech: Utterance, intent: Intent) =>
      plainRequest(intent, speech, !!parent(speech, intent)),
    joined(speech: Utterance, intent: Intent, topic: Topic | null): Question {
      const changed = !!topic && topics.answering(topic, speech);
      const question = combine(speech, intent, topic);
      return changed ? { ...question, changed } : question;
    },
    question: (speech: Utterance, intent: Intent) =>
      combine(speech, intent, parent(speech, intent)),
  };
}

/** Turns what they say into questions: answers in Automatic, cards otherwise. */
export function questionThread(services: LiveServices, options: Options) {
  const { image } = options;
  const { auto } = image;
  const preview = pendingPreview(services);
  const topics = questionTopics(options.own);
  const words = meaning(services, auto, topics);

  /** Nothing goes out, and no picture is taken, for words from a while ago. */
  const automatic = (speech: Utterance) =>
    image.automatic() && !isLate(services, speech);

  function start(said: Said) {
    const { speech } = said;
    words.sharing.hear(speech.text);
    image.heard(speech);
    const intent = words.read(speech);
    if (
      !words.plain(speech, intent) &&
      services.settings().questions.skipSmallTalk
    )
      return void words
        .check(said, options)
        .then((verdict) => queue.decide(said, verdict));
    said.verdict = intent;
    if (automatic(speech) && /new|continue/.test(intent.kind))
      auto.prepare(words.question(speech, intent));
  }
  function present(next: Question, card: string | undefined) {
    const { unclear, mixed } = next;
    // Maybe another language or two voices at once: a person looks first.
    if (automatic(next) && !unclear && !mixed) {
      auto.accept(next);
      return undefined;
    }
    if (isLate(services, next))
      return image.card({ ...next, visual: false }, card);
    const id = image.card(next, card);
    void words.look(id, next, options);
    return id;
  }
  function decided(speech: Utterance, intent: Intent) {
    preview.finish(speech, false);
    if (intent.kind === "ignore") return;
    // Kept apart, where it can't spoil the question before it.
    if (speech.unclear || speech.mixed)
      return void present(combine(speech, intent, null), undefined);
    const topic = words.parent(speech, intent);
    const next = words.joined(speech, intent, topic);
    if (intent.kind === "wait") {
      preview.start(next);
      return topics.remember(next, undefined, true);
    }
    topics.remember(next, present(next, topic?.card), false);
  }
  const queue = speechQueue({
    start,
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
  const { speaking, settled, finished } = queue;
  return {
    speaking,
    settled,
    finished,
    pending: preview.read,
    pendingSpeech: () => preview.speech() ?? queue.last() ?? auto.waiting(),
    complete: (speech: Utterance | null) =>
      speech && completed(speech, topics.recent(speech)),
    invalidate: clear,
    /** The automatic answer became a card for the person to send. */
    asked: topics.restore,
    sent: topics.sent,
    dismiss: topics.dismiss,
    reset: () => {
      clear();
      topics.clear();
    },
  };
}
