import { MAX_WAITING_QUESTIONS } from "./suggestions";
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
}

export type Topic = {
  speech: Question;
  card: string | undefined;
  sent: boolean;
  incomplete: boolean;
};
/** Said in the same breath as the question before it, whatever it is. */
const SAME_BREATH_MS = 3000;
/** Words that ask nothing by themselves add to a question this recent. */
const ADDS_MS = 8000;

export function belongs(topic: Topic, speech: Utterance, intent: Intent) {
  if (intent.kind === "continue") return true;
  if (topic.incomplete) return intent.kind === "wait";
  const gap = speechGapMs(topic.speech, speech);
  return (
    gap <= SAME_BREATH_MS || (gap <= ADDS_MS && !soundsLikeRequest(speech.text))
  );
}

export function questionTopics() {
  // Keep a bounded recent question per identified speaker. A panelist
  // may come back to their own question after another person interrupts.
  let topics: Topic[] = [];
  const recent = (speech: Utterance) => {
    if (speech.mixed) return null;
    const topic = speech.speakerName
      ? topics.find((t) => t.speech.speakerName === speech.speakerName)
      : topics[0]?.speech.speakerName
        ? undefined
        : topics[0];
    if (!topic) return null;
    return speechGapMs(topic.speech, speech) <=
      (topic.incomplete ? 60000 : 20000)
      ? topic
      : null;
  };
  return {
    recent,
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
