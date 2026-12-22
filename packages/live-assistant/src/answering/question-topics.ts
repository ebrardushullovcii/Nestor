import { MAX_WAITING_QUESTIONS } from "./suggestions";
import type { OwnSpeech } from "../transcription/own-speech";
import { soundsLikeRequest } from "../transcription/phrase-end";
import {
  speechGapMs,
  type Utterance,
} from "../transcription/utterance-grouper";
import type { Intent } from "./question-intent";

export interface Question extends Utterance {
  visual: boolean;
  scope?: Intent["scope"];
  continued: boolean;
  /** Clearly a request by its own words. */
  plain: boolean;
  update: boolean;
  changed?: boolean;
}

export type Topic = {
  speech: Question;
  card: string | undefined;
  sent: boolean;
  incomplete: boolean;
};
/** Said in the same breath as the question before it, whatever it is. */
const SAME_BREATH_MS = 3000;
/** More than "sure, let me think": the person is answering, so the question is settled. */
const ANSWERING_WORDS = 8;
/** A long spoken answer can still be corrected. */
const ANSWERING_MS = 180_000;
/** Words that ask nothing by themselves add to a question this recent. */
const ADDS_MS = 8000;

export function combine(
  speech: Utterance,
  intent: Intent,
  topic: Topic | null,
): Question {
  return {
    ...speech,
    plain: soundsLikeRequest(speech.text) || !!topic?.speech.plain,
    continued: !!topic,
    update: !!topic?.sent || !!topic?.speech.update,
    scope: intent.scope ?? topic?.speech.scope,
    visual: intent.visual || !!topic?.speech.visual,
    text: topic
      ? (topic.speech.text + " " + speech.text).slice(-16000)
      : speech.text,
  };
}

/** The rest of a sentence that was still open, with its beginning. */
export function completed(speech: Utterance, prior: Topic | null): Utterance {
  return prior?.incomplete && prior.speech.utteranceId !== speech.utteranceId
    ? combine(speech, { kind: "continue", visual: false }, prior)
    : speech;
}

export function belongs(
  topic: Topic,
  speech: Utterance,
  { kind, answering }: Intent & { answering: boolean },
) {
  if (topic.incomplete) return kind === "continue" || kind === "wait";
  // A whole question stands on its own. Joined to an older one it would be
  // answered about the wrong thing, with the wrong picture.
  const whole = soundsLikeRequest(speech.text);
  const gap = speechGapMs(topic.speech, speech);
  // Only words that change the task reach a person who is already answering.
  if (answering) return !whole && kind === "continue";
  if (topic.sent)
    return !whole && (kind === "continue" || gap <= SAME_BREATH_MS);
  if (gap <= SAME_BREATH_MS) return true;
  return !whole && (kind === "continue" || gap <= ADDS_MS);
}

export function questionTopics(own: OwnSpeech) {
  // Keep a bounded recent question per identified speaker. A panelist
  // may come back to their own question after another person interrupts.
  let topics: Topic[] = [];
  /** The person had begun answering it aloud when these words came. */
  const answering = ({ incomplete, speech }: Topic, next: Utterance) =>
    !incomplete && own.words(speech.heardAt, next.startedAt) >= ANSWERING_WORDS;
  const recent = (speech: Utterance) => {
    if (speech.mixed) return null;
    const topic = speech.speakerName
      ? topics.find((t) => t.speech.speakerName === speech.speakerName)
      : topics[0]?.speech.speakerName
        ? undefined
        : topics[0];
    if (!topic) return null;
    const known = answering(topic, speech)
      ? ANSWERING_MS
      : topic.incomplete
        ? 60000
        : 20000;
    return speechGapMs(topic.speech, speech) <= known ? topic : null;
  };
  return {
    recent,
    answering,
    remember(speech: Question, card: string | undefined, incomplete: boolean) {
      const topic = { speech, card, sent: !card && !incomplete, incomplete };
      topics = [
        topic,
        ...topics.filter((t) => t.speech.speakerName !== speech.speakerName),
      ].slice(0, MAX_WAITING_QUESTIONS);
    },
    restore: (card: string) => {
      const topic = topics[0];
      if (topic) {
        topic.sent = false;
        topic.card = card;
      }
    },
    sent: (id: string) => {
      const topic = topics.find((t) => t.card === id);
      if (topic) {
        topic.sent = true;
        topic.card = undefined;
      }
    },
    dismiss: (id: string) => {
      topics = topics.filter((t) => t.card !== id);
    },
    clear: () => {
      topics = [];
    },
  };
}
