import type { Utterance } from "../transcription/their-phrases";
import { samePhrase } from "./asked-phrases";
import { heardAgain } from "./asked-words";
import { hasQuestion } from "./same-question";
import type { Intent } from "./question-intent";
import { MAX_WAITING_QUESTIONS } from "./suggestions";

export interface Question extends Utterance {
  visual: boolean;
  scope?: Intent["scope"];
  continued: boolean;
  /** Clearly a request by its own words. */
  plain: boolean;
  /** It stood on a card, so the person expects its answer. */
  seen?: boolean;
  update: boolean;
  /** What they had said of the same phrase before it, which is no part of it. */
  behind?: string;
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
  /** What they set up behind its question, which its card doesn't show. The next question may be what it is for. */
  setUp?: { readonly topic: Topic; readonly behind: Question } | undefined;
  /** From when on what the person says is a reply to its question. None while it is only a set-up. */
  since: string | undefined;
  /** The newer one that has its words. */
  follower?: Topic;
  /** The person stopped its answer, so nothing answers it by itself. */
  stopped?: boolean | undefined;
  /** With the card its words were on. */
  dismissed?: boolean;
};
export const newestOf = (topic: Topic): Topic =>
  topic.follower ? newestOf(topic.follower) : topic;

/** Whose words it has, and from which phrases. */
export const sourcesOf = (
  speech: Utterance,
  within: readonly (Topic | null)[],
) => ({
  speakers: [
    ...new Set([
      speech.speakerName,
      ...within.flatMap((topic) => topic?.speakers ?? []),
    ]),
  ],
  phrases: [
    speech.utteranceId,
    ...within.flatMap((topic) => topic?.phrases ?? []),
  ],
});

/** What was set up behind it went with another question, so only its own words are left. */
function withoutSetUp(topic: Topic, taken: readonly unknown[]) {
  const { setUp, card } = topic;
  if (!setUp || !taken.includes(setUp.topic)) return;
  Object.assign(topic, {
    speech: setUp.behind,
    setUp: undefined,
    incomplete: false,
    sent: !card,
  });
}

/** Sent questions of which an answer can still be stopped. */
const MAX_SENT = 20;

/** The questions so far, newest first, and whose they are. */
export function topicList() {
  let topics: Topic[] = [];
  /** In the words they were sent in, which the topic can have in other ones by now. */
  let sent: { words: string; topic: Topic }[] = [];
  return {
    all: () => topics,
    newest: () => topics[0],
    /** What became of a question that was sent in these words, or has them by now. */
    sent(words: string | null | undefined) {
      const same = (one: (typeof sent)[number]) =>
        one.words === words || newestOf(one.topic).speech.text === words;
      const topic = sent.find(same)?.topic;
      return topic && newestOf(topic);
    },
    /** The questions on this card, also one that newer ones pushed out. */
    onCard: (card: string) => [
      ...new Set(
        [...topics, ...sent.map(({ topic }) => newestOf(topic))].filter(
          (topic) => topic.card === card,
        ),
      ),
    ],
    /** In the place of the questions it was joined to. A person has one. */
    add(next: Topic, within: readonly (Topic | null | undefined)[]) {
      const { speakers, phrases, speech } = next;
      const { behind } = speech;
      const has = (topic: Topic) =>
        within.includes(topic) ||
        (phrases.includes(topic.speech.utteranceId) &&
          !(behind && hasQuestion(behind, topic.speech.text)) &&
          heardAgain(speech.text, topic.speech.text)) ||
        hasQuestion(speech.text, topic.speech.text);
      for (const topic of topics) if (has(topic)) topic.follower ??= next;
      const others = topics.filter((topic) => !within.includes(topic));
      for (const topic of others) withoutSetUp(topic, within);
      for (const topic of others)
        topic.speakers = topic.speakers.filter((s) => !speakers.includes(s));
      topics = [next, ...others.filter((topic) => topic.speakers.length)].slice(
        0,
        MAX_WAITING_QUESTIONS,
      );
      if (next.sent)
        sent = [{ words: speech.text, topic: next }, ...sent].slice(
          0,
          MAX_SENT,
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
      const own = speakerName
        ? topics.find((t) => t.speakers.includes(speakerName))
        : undefined;
      // Who asked it may not be known yet: the meeting can name a person in the middle of a sentence.
      const open = topics[0]?.speakers.includes(undefined) ? topics[0] : null;
      return own ?? open;
    },
  };
}
