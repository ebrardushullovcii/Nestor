import type { LiveServices } from "../live-services";
import {
  speechGapMs,
  type Utterance,
} from "../transcription/utterance-grouper";
import type { Intent } from "./question-intent";

export interface Question extends Utterance {
  visual: boolean;
  scope?: Intent["scope"];
  continued: boolean;
  update: boolean;
}

export type Topic = {
  speech: Question;
  card: string | undefined;
  sent: boolean;
  incomplete: boolean;
};
export function questionTopics(services: LiveServices) {
  // Keep a bounded recent question per identified speaker. A panelist
  // may come back to their own question after another person interrupts.
  let topics: Topic[] = [];
  const recent = (speech: Utterance) => {
    if (!services.settings().questions.joinFollowUps || speech.mixed)
      return null;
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
      ].slice(0, services.settings().questions.maxSuggestions);
    },
    restore(card: string) {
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
    clear() {
      topics = [];
    },
  };
}
