import type { LiveSuggestion } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { OwnSpeech } from "../transcription/own-speech";
import { speechGapMs, type Utterance } from "../transcription/their-phrases";
import { asksBefore, leftOpen } from "../transcription/phrase-end";
import type { Intent } from "./question-intent";
import { combine, cutOff } from "./joined-words";
import { ANSWERED_WORDS, OLD_MS, onceOlder } from "./suggestions";
import { topicList, sourcesOf, type Question, type Topic } from "./topic-list";
import { askedTopics } from "./asked-topics";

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
