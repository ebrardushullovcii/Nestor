import type { LiveSuggestion } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { OwnSpeech } from "../transcription/own-speech";
import { speechGapMs, type Utterance } from "../transcription/their-phrases";
import { samePhrase } from "./asked-phrases";
import { holds } from "./asked-words";
import type { Intent } from "./question-intent";
import {
  ANSWERED_WORDS,
  MAX_WAITING_QUESTIONS,
  OLD_MS,
  onceOlder,
} from "./suggestions";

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
  /** The newer one that has its words. */
  follower?: Topic;
  /** With the card its words were on. */
  dismissed?: boolean;
};
/** "Let me see." is a reply. An "mhm" or "right, okay" counts no words at all. */
const REPLY_WORDS = 3;
/** More than "sure, let me think": the person is answering, so the question is settled. */
const ANSWERING_WORDS = 8;
/** A long spoken answer can still be corrected. */
const ANSWERING_MS = 180_000;
/** Until then, words can be about the question before them. */
const RECENT_MS = 20_000;
/** How long a set-up or cut-off sentence waits for the rest. */
const UNFINISHED_MS = 60_000;

const waitsFor = (incomplete: boolean) => (incomplete ? UNFINISHED_MS : OLD_MS);

/** The questions so far, newest first, and whose they are. */
function topicList() {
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
    remove(over: readonly Topic[], one?: Topic, left?: () => Topic) {
      const before = topics;
      topics = before.filter((topic) => !over.includes(topic));
      const rest = left?.();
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
type Topics = ReturnType<typeof topicList>;

const newestOf = (topic: Topic): Topic =>
  topic.follower ? newestOf(topic.follower) : topic;

/** Whose words it has, and from which phrases. */
const sourcesOf = (speech: Utterance, within: readonly (Topic | null)[]) => ({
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

/** How long what they said can still be added to. */
export function questionTopics(
  services: LiveServices,
  own: OwnSpeech,
  /** One that waited is too old now. */
  lapsed: () => void,
) {
  const topics = topicList();
  /** The person had begun answering it aloud when these words came. */
  const answering = ({ incomplete, speech }: Topic, next: Utterance) =>
    !incomplete && own.words(speech.heardAt, next.startedAt) >= ANSWERING_WORDS;
  /** The person answered at length, so whatever they left open is over. */
  const settled = ({ incomplete, speech }: Topic, until?: string) =>
    incomplete && own.words(speech.heardAt, until) >= ANSWERED_WORDS;
  function patience(topic: Topic, speech: Utterance) {
    if (answering(topic, speech)) return ANSWERING_MS;
    return topic.incomplete ? UNFINISHED_MS : RECENT_MS;
  }
  return {
    answering,
    replied: ({ speech }: Topic, next: Utterance) =>
      own.words(speech.saidAt ?? speech.heardAt, next.startedAt) >= REPLY_WORDS,
    recent(speech: Utterance) {
      const topic = topics.of(speech);
      if (!topic || speech.rest?.asked) return topic;
      if (settled(topic, speech.startedAt)) return null;
      return speechGapMs(topic.speech, speech) <= patience(topic, speech)
        ? topic
        : null;
    },
    /** Theirs, not asked yet and not finished on a card. */
    waiting(now: number) {
      const topic = topics.newest();
      if (!topic || topic.sent || (topic.card && !topic.incomplete)) return;
      const { incomplete, speech } = topic;
      const age = now - Date.parse(speech.heardAt);
      const answered = own.words(speech.heardAt) >= ANSWERED_WORDS;
      return answered || age > waitsFor(incomplete) ? undefined : topic;
    },
    remember(
      speech: Question,
      { card, sent = false, incomplete = false }: Partial<Topic> = {},
      joined: Topic | null = null,
    ) {
      const sources = sourcesOf(speech, [joined]);
      topics.add({ speech, ...sources, card, sent, incomplete }, [joined]);
      onceOlder(services, { ...speech, than: waitsFor(incomplete) }, lapsed);
    },
    ...answered(topics),
  };
}

/** What becomes of a question once the person deals with it. */
function answered(topics: Topics) {
  const on = (card: string | undefined) =>
    card ? topics.all().find((topic) => topic.card === card) : undefined;
  return {
    /** The question on this card. */
    on: (card: string | undefined) => on(card)?.speech,
    /** On its way out. It keeps its card until it is. */
    asked(speech: Question, card: string | undefined) {
      const within = topics
        .all()
        .filter((topic) => speech.text.includes(topic.speech.text));
      const sources = sourcesOf(speech, within);
      const topic = topics.add(
        { speech, ...sources, card, sent: true, incomplete: false },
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
    /** The rest of its phrase, too little to be asked again. */
    completed: (speech: Utterance, text: string) => {
      const topic = topics.all().find((t) => samePhrase(t.speech, speech));
      if (topic) topic.speech = { ...topic.speech, text };
    },
    /** Its answer became this card. */
    restore: ({ utteranceId }: Question, card: string) => {
      const topic = topics
        .all()
        .find(({ phrases }) => phrases.includes(utteranceId));
      if (topic) Object.assign(topic, { card, sent: false });
    },
    /** What was never on the card stays, read on its own. */
    dismiss: (
      { id, text }: Pick<LiveSuggestion, "id" | "text">,
      alone: (speech: Question) => Question,
    ) => {
      const over = topics.all().filter((topic) => topic.card === id);
      const more = over.find(({ speech }) => speech.text.startsWith(text));
      const left = more?.speech.text.slice(text.length).trim();
      for (const topic of over) topic.dismissed = true;
      if (!more || !left) return topics.remove(over);
      topics.remove(over, more, () => ({
        ...more,
        speech: alone({ ...more.speech, text: left }),
        card: undefined,
        sent: false,
        dismissed: false,
      }));
    },
    clear: () => topics.remove(topics.all()),
  };
}
