import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveServices } from "../live-services";
import { soundsLikeRequest } from "../transcription/phrase-end";
import type { OwnSpeech } from "../transcription/own-speech";
import type { Utterance } from "../transcription/their-phrases";
import type { AutoAnswer } from "./auto-answer";
import { shareCue } from "./question-cues";
import { classify } from "./question-check";
import { fallbackIntent, plainRequest, type Intent } from "./question-intent";
import {
  belongs,
  combine,
  type Question,
  type questionTopics,
  type Topic,
} from "./question-topics";
import type { Said } from "./speech-queue";
import type { visualQuestion } from "./visual-question";

export interface ThreadOptions {
  readonly model: () => LiveAnswerModel | null;
  readonly sessionId: () => string;
  readonly image: ReturnType<typeof visualQuestion>;
  readonly own: OwnSpeech;
  /** The words so far are on a card, so nothing else has to show them. */
  readonly onEarly: () => void;
}

// A slow check leaves the local cues to decide. It never shares its time with
// anything a person can set.
const CHECK_MS = 4000;

/** What their words mean next to what they said before. */
export function questionMeaning(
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
    { model, sessionId }: ThreadOptions,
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
  async function look(card: string, next: Question, options: ThreadOptions) {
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
