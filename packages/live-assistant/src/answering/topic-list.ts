import type { Utterance } from "../transcription/their-phrases";
import { samePhrase } from "./asked-phrases";
import { holds } from "./asked-words";
import type { Intent } from "./question-intent";
import { MAX_WAITING_QUESTIONS } from "./suggestions";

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
  /** Everyone with words in it, by name where it is known. All can add to it. */
  speakers: readonly (string | undefined)[];
  /** The phrases its words are from. */
  phrases: readonly string[];
  card: string | undefined;
  sent: boolean;
  incomplete: boolean;
  /** From when on what the person says is a reply to its question. None while it is only a set-up. */
  since: string | undefined;
  /** The newer one that has its words. */
  follower?: Topic;
  /** With the card its words were on. */
  dismissed?: boolean;
};
/** The questions so far, newest first, and whose they are. */
export function topicList() {
  let topics: Topic[] = [];
  return {
    all: () => topics,
    newest: () => topics[0],
    /** In the place of the questions it was joined to. A person has one. */
    add(next: Topic, within: readonly (Topic | null | undefined)[]) {
      const { speakers, phrases, speech } = next;
      const has = (topic: Topic) =>
        within.includes(topic) ||
        (phrases.includes(topic.speech.utteranceId) &&
          holds(speech.text, topic.speech.text)) ||
        speech.text.includes(topic.speech.text);
      for (const topic of topics) if (has(topic)) topic.follower ??= next;
      const others = topics.filter((topic) => !within.includes(topic));
      for (const topic of others)
        topic.speakers = topic.speakers.filter((s) => !speakers.includes(s));
      topics = [next, ...others.filter((topic) => topic.speakers.length)].slice(
        0,
        MAX_WAITING_QUESTIONS,
      );
      return next;
    },
    /** What is left of one keeps its place among the others. */
    remove(over: readonly Topic[], one?: Topic, rest?: Topic) {
      const before = topics;
      topics = before.filter((topic) => !over.includes(topic));
      if (rest)
        topics = before
          .map((topic) => (topic === one ? rest : topic))
          .filter((topic) => !over.includes(topic));
    },
    of(speech: Utterance): Topic | null {
      // The rest of a phrase is for the question its beginning was asked in.
      if (speech.rest?.asked)
        return topics.find((t) => samePhrase(t.speech, speech)) ?? null;
      const { speakerName, mixed } = speech;
      // Two at once: nobody's in particular.
      if (mixed) return topics[0] ?? null;
      const known = speakerName ? topics : topics.slice(0, 1);
      return known.find((t) => t.speakers.includes(speakerName)) ?? null;
    },
  };
}
