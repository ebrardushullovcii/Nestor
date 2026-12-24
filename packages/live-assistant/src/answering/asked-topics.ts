import type { LiveTurn } from "@nestor/contracts";
import type { Utterance } from "../transcription/their-phrases";
import { joinWords } from "./asked-phrases";
import { hasQuestion } from "./same-question";
import {
  newestOf,
  sourcesOf,
  type Question,
  type Topic,
  type topicList,
} from "./topic-list";

/** What becomes of a question once it is sent, until its answer is stopped. */
export function askedTopics(
  topics: ReturnType<typeof topicList>,
  /** From when on own words are a reply to it. */
  sinceOf: (
    speech: Question,
    incomplete: boolean,
    joined?: Topic,
  ) => string | undefined,
) {
  /** Stopped before it was known what the phrase means. */
  let undecided: { id: string; words: string }[] = [];
  /** With the question they add to. */
  const wordsOf = ({ rest, text }: Utterance, joined: Topic | null) =>
    joinWords(rest?.asked ?? joined?.speech.text, text);
  return {
    /** On its way out. It keeps its card until it is. */
    asked(speech: Question, card: string | undefined) {
      const within = topics
        .all()
        .filter((topic) => hasQuestion(speech.text, topic.speech.text));
      const sources = sourcesOf(speech, within);
      undecided = undecided.filter(({ id }) => !sources.phrases.includes(id));
      const first = within.findLast(({ since }) => since);
      const since = sinceOf(speech, false, first);
      const topic = topics.add(
        { speech, ...sources, card, sent: true, incomplete: false, since },
        within,
      );
      return {
        topic,
        /** They added to it, or it was asked with more: the newer one has all of it. */
        followed: () => !!topic.follower,
        accepted: () => {
          topic.card = undefined;
        },
        /** It couldn't go out. Returns what waits for a card again: it, or the newer one with its words. */
        back: () => {
          topic.sent = false;
          const now = newestOf(topic);
          if (now.dismissed) return;
          return now === topic || !(now.sent || now.card) ? now : undefined;
        },
      };
    },
    /** It has all of a stopped one in it. */
    addsToStopped: ({ text }: Question) =>
      topics.all().some((t) => t.stopped && hasQuestion(text, t.speech.text)),
    /** Nothing answers it by itself, whatever is added. */
    isStopped: (speech: Utterance, joined: Topic | null) =>
      !!joined?.stopped ||
      undecided.some(
        ({ id, words }) =>
          id === speech.utteranceId &&
          hasQuestion(wordsOf(speech, joined), words),
      ),
    /** The person stopped its answer. Returns it as it is by now, while it is known. */
    stopped: ({ utteranceId: id, heard: words }: LiveTurn) => {
      const topic = topics.sent(words);
      if (topic) topic.stopped = true;
      else if (id && words) undecided.push({ id, words });
      return topic;
    },
    forget: () => {
      undecided = [];
    },
  };
}
