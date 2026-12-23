import type { LiveSuggestion } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { OwnSpeech } from "../transcription/own-speech";
import { speechGapMs, type Utterance } from "../transcription/their-phrases";
import { asksBefore } from "../transcription/phrase-end";
import { samePhrase } from "./asked-phrases";
import { ANSWERED_WORDS, OLD_MS, onceOlder } from "./suggestions";
import { topicList, type Question, type Topic } from "./topic-list";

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

const waitsFor = (since: Topic["since"]) => (since ? OLD_MS : UNFINISHED_MS);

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

/** What they add to a question doesn't undo that the person replied to it. */
const askedSince =
  (own: OwnSpeech) =>
  (speech: Utterance, incomplete: boolean, joined?: Topic | null) => {
    const { text, startedAt, saidAt, heardAt } = speech;
    const before = joined?.since;
    if (before && own.words(before, startedAt) >= REPLY_WORDS) return before;
    const asks = !!before || !incomplete || asksBefore(text);
    return asks ? (saidAt ?? heardAt) : undefined;
  };

/** How long what they said can still be added to. */
export function questionTopics(
  services: LiveServices,
  own: OwnSpeech,
  /** One that waited is too old now. */
  lapsed: () => void,
) {
  const topics = topicList();
  const sinceOf = askedSince(own);
  function lapses({ speech, since }: Pick<Topic, "speech" | "since">) {
    onceOlder(services, { ...speech, than: waitsFor(since) }, lapsed);
  }
  /** The person had begun answering it aloud when these words came. */
  const answering = ({ incomplete, speech }: Topic, next: Utterance) =>
    !incomplete && own.words(speech.heardAt, next.startedAt) >= ANSWERING_WORDS;
  /** The person answered at length, so a set-up nobody finished is over. */
  const settled = ({ since, speech }: Topic, until?: string) =>
    !since && own.words(speech.heardAt, until) >= ANSWERED_WORDS;
  function patience(topic: Topic, speech: Utterance) {
    if (answering(topic, speech)) return ANSWERING_MS;
    return topic.incomplete ? UNFINISHED_MS : RECENT_MS;
  }
  return {
    answering,
    replied: ({ since, speech }: Topic, next: Utterance) =>
      own.words(since ?? speech.saidAt ?? speech.heardAt, next.startedAt) >=
      REPLY_WORDS,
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
      const { since, speech } = topic;
      const age = now - Date.parse(speech.heardAt);
      const answered = own.words(speech.heardAt) >= ANSWERED_WORDS;
      return answered || age > waitsFor(since) ? undefined : topic;
    },
    remember(
      speech: Question,
      { card, sent = false, incomplete = false }: Partial<Topic> = {},
      joined: Topic | null = null,
    ) {
      const sources = sourcesOf(speech, [joined]);
      const since = sinceOf(speech, incomplete, joined);
      topics.add({ speech, ...sources, card, sent, incomplete, since }, [
        joined,
      ]);
      lapses({ speech, since });
    },
    ...answered(topics, { sinceOf, lapses }),
  };
}

/** What becomes of a question once the person deals with it. */
function answered(
  topics: Topics,
  {
    sinceOf,
    lapses,
  }: {
    sinceOf: ReturnType<typeof askedSince>;
    lapses: (topic: Topic) => void;
  },
) {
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
      const speech = alone({ ...more.speech, text: left });
      const rest: Topic = {
        ...more,
        speech,
        since: sinceOf(speech, more.incomplete),
        card: undefined,
        sent: false,
        dismissed: false,
      };
      topics.remove(over, more, rest);
      lapses(rest);
    },
    clear: () => topics.remove(topics.all()),
  };
}
