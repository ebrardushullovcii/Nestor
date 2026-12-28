import type { LiveSuggestion, LiveTurn } from "@nestor/contracts";
import {
  hasQuestion,
  heardAgain,
  includesQuestion,
} from "../language/compare-words";
import { asksBefore, leftOpen } from "../language/phrase-end";
import {
  type Intent,
  joinWords,
  type Question,
  samePhrase,
  speechGapMs,
  type Topic,
  type Utterance,
} from "../language/speech";
import type { LiveServices } from "../ports";
import { OLD_MS, onceOlder } from "../timing";
import type { OwnSpeech } from "../transcription/own-speech";
import { combine, cutOff } from "./joined-words";
import { ANSWERED_WORDS, MAX_WAITING_QUESTIONS } from "./suggestions";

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
  const asked = askedTopics(topics, sinceOf);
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
    /** The set-up behind an older question, until the person is answering that. */
    setUp(speech: Utterance) {
      const setUp = topics.of(speech)?.setUp?.topic;
      if (!setUp) return null;
      const said = own.words(setUp.speech.heardAt, speech.startedAt);
      return said >= ANSWERING_WORDS ? null : setUp;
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
      {
        card,
        stopped,
        setUp,
        sent = false,
        incomplete = false,
      }: Partial<Topic> = {},
      joined: Topic | null = null,
    ) {
      const sources = sourcesOf(speech, [joined]);
      const since = sinceOf(speech, incomplete, joined);
      const topic = { speech, ...sources, card, sent, incomplete, since };
      topics.add({ ...topic, stopped, setUp }, [joined]);
      lapses({ speech, since });
    },
    ...asked,
    ...answered(topics, { sinceOf, lapses }),
    clear() {
      topics.remove(topics.all());
      asked.forget();
    },
  };
}

/** Without the question that was asked in the same phrase. */
function withoutRest(speech: Utterance): Utterance {
  const words = { ...speech };
  delete words.rest;
  return words;
}

/** Words that wait for a question, said behind one that was whole already. */
export function setUpBehind(
  topic: Topic | null,
  speech: Utterance,
  intent: Intent,
): Topic["setUp"] {
  if (!topic || !cutOff(intent, speech)) return undefined;
  const { since, setUp } = topic;
  if (!since || leftOpen(speech.text)) return setUp;
  const before = setUp?.topic ?? null;
  const words = withoutRest(speech);
  const next: Topic = {
    speech: combine(words, intent, before),
    ...sourcesOf(speech, [before]),
    card: undefined,
    sent: false,
    incomplete: true,
    since: undefined,
  };
  return { topic: next, behind: setUp?.behind ?? topic.speech };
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
    /** The question that went out in these words, as it is by now. */
    sentAs: (words: string | null) => topics.sent(words),
    /** The end of a sentence that went out in these words. */
    completed: (words: string, text: string) => {
      const topic = topics.sent(words);
      if (topic) topic.speech = { ...topic.speech, text };
    },
    /** Its answer became this card. */
    restore: (question: Question, card: string) => {
      const topic = topics.sent(question.text);
      if (topic) Object.assign(topic, { card, sent: false });
    },
    /** What was never on the card stays, read on its own. */
    dismiss: (
      { id, text }: Pick<LiveSuggestion, "id" | "text">,
      alone: (speech: Question) => Question,
    ) => {
      const over = topics.onCard(id);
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
  };
}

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
function topicList() {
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
        includesQuestion(speech, topic.speech);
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

/** What becomes of a question once it is sent, until its answer is stopped. */
function askedTopics(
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
        .filter((topic) => includesQuestion(speech, topic.speech));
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
    addsToStopped: (question: Question) =>
      topics
        .all()
        .some((t) => t.stopped && includesQuestion(question, t.speech)),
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
