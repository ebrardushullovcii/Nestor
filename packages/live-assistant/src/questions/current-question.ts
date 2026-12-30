import { joinedSpans } from "../transcription/question-sound";
import type {
  LiveComingAnswer,
  LiveCurrentQuestion,
  LiveSuggestion,
} from "@nestor/contracts";
import { hasQuestion } from "../language/compare-words";
import { isSmallTalk } from "../language/question-intent";
import {
  joinWords,
  type Question,
  samePhrase,
  type Topic,
  type Utterance,
} from "../language/speech";
import type { LiveServices } from "../ports";
import type { OpenPhrase } from "./open-phrase";
import type { Said } from "./speech-queue";

/** What pressing Answer asks at this moment. */
export interface CurrentQuestion {
  readonly speech: Utterance;
  readonly visual: boolean;
  readonly scope: Question["scope"];
  /** The card it is on. */
  readonly card?: LiveSuggestion;
  /** The automatic answer that is on its way to it. */
  readonly held?: Question;
  /** Words were added that are not on that card, or in that answer, yet. */
  readonly grown: boolean;
  /** The phrases in it that are not over, as far as they were heard. */
  readonly within: readonly Utterance[];
}

interface Seen extends CurrentQuestion {
  /** Something in it was said behind an answer, so it has to be seen. */
  readonly adds: boolean;
}

interface Sources {
  /** Every question on a card. */
  readonly cards: () => readonly LiveSuggestion[];
  /** Every question that is going out. */
  readonly coming: () => readonly LiveComingAnswer[];
  /** The newest question waiting on a card. */
  readonly card: () => LiveSuggestion | undefined;
  /** The automatic answer nobody sees yet. */
  readonly held: () => Question | undefined;
  /** A question on no card: a set-up that waits for the rest, or any in Manual. */
  readonly waiting: () => Topic | undefined;
  /** The card of the phrase they are still in, and the words it holds. */
  readonly early: () => { speech: Utterance; card: string } | undefined;
  /** Answer was pressed, and its answer is not on screen yet. */
  readonly pressed: () => boolean;
  /** Pressing Answer now would only be that press once more. */
  readonly repeats: (now: CurrentQuestion) => boolean;
  /** It is a question of its own, not more of the one before it, and what was set up for it. */
  readonly opens: (speech: Utterance) => { setUp: string } | null;
  /** Said behind a question that was pressed for, whose answer began. */
  readonly adds: (speech: Utterance) => boolean;
  /** What they said that is not decided yet, oldest first. */
  readonly said: () => readonly Said[];
  readonly open: OpenPhrase["open"];
  /** What they said last, and the text of the question it is part of. */
  readonly last: () => { said: Utterance; text: string } | undefined;
  readonly asked: OpenPhrase["asked"];
}

interface Shown extends Pick<CurrentQuestion, "card" | "held"> {
  /** What they see it as, and the newest words in it. */
  readonly seen?: Utterance | undefined;
  readonly newest?: Utterance | undefined;
  readonly text: string;
  readonly later: readonly Utterance[];
}

/** Heard, and not known yet to be small talk. */
function coming({ said, ...from }: Sources) {
  const open = from.open();
  const words = said()
    .filter(({ verdict }) => verdict?.()?.kind !== "ignore")
    .map(({ speech }) => speech)
    .filter(({ text }) => !isSmallTalk(text));
  const known = said().some(
    ({ speech }) => samePhrase(speech, open) && speech.text === open?.text,
  );
  if (!open || known || isSmallTalk(open.text)) return words;
  return [...words.filter((speech) => !samePhrase(speech, open)), open];
}

/** The text on the card, which grows with its own phrase, and all words after it. */
function onCard(card: LiveSuggestion, from: Sources) {
  const words = coming(from);
  const early = from.early();
  if (early?.card !== card.id) return { text: card.text, later: words };
  const own = words.find((speech) => samePhrase(speech, early.speech));
  return {
    text: own
      ? joinWords(
          own.rest?.asked ??
            card.text.slice(0, -early.speech.text.length).trim(),
          own.text,
        )
      : card.text,
    later: words.filter((speech) => speech !== own),
  };
}

const alone = (seen: Utterance, later: Shown["later"]): Shown => ({
  seen,
  text: seen.text,
  later,
});

/** The question on this card, with what no card shows. */
function carded(card: LiveSuggestion, from: Sources): Shown {
  const { id: utteranceId } = card;
  const { text, later } = onCard(card, from);
  const now = { card, seen: { utteranceId, ...card }, text, later };
  const topic = from.waiting();
  if (!topic || hasQuestion(text, topic.speech.text)) return now;
  const { speech: waiting } = topic;
  if (topic.card === card.id)
    return { ...now, newest: waiting, text: waiting.text };
  // An older set-up is for what they are saying now, an older question isn't.
  return !topic.since && later.length
    ? { ...now, text: joinWords(waiting.text, text) }
    : now;
}

/** On no card at all. */
const heard = (
  last: ReturnType<Sources["last"]>,
  later: Shown["later"],
): Shown =>
  last && !later.length
    ? { ...alone({ ...last.said, text: last.text }, later), newest: last.said }
    : { text: later[0]?.rest?.asked ?? "", later };

const isNewer = (
  question: Question,
  than: Pick<Utterance, "heardAt"> | undefined,
) => !than || than.heardAt <= question.heardAt;

/** They are asking something else by now. Its own card has it already. */
const apart = (first: Utterance | undefined, from: Sources) =>
  first && !samePhrase(first, from.early()?.speech) ? from.opens(first) : null;

/** The answer on its way, unless they asked something after it. */
function answering(from: Sources, card: LiveSuggestion | undefined) {
  const held = from.held();
  const waiting = from.waiting();
  // In Manual, a new question is on no card.
  const asked = waiting?.incomplete ? undefined : waiting?.speech;
  return held && isNewer(held, card) && isNewer(held, asked) ? held : undefined;
}

/** A newer one went out, so what they say now is not for this card. */
const overtaken = ({ heardAt }: LiveSuggestion, from: Sources) =>
  heardAt < (from.asked()?.heardAt ?? "");

/** The newest question, before the words that are still coming. */
function newest(from: Sources): Shown {
  const card = from.card();
  const held = answering(from, card);
  const waiting = from.waiting();
  const later = coming(from);
  const next = apart(later[0], from);
  if (next) return { text: next.setUp, later };
  if (held) return { ...alone(held, later), held };
  const own = !card || waiting?.card !== card.id;
  if (waiting && own && isNewer(waiting.speech, card))
    return alone(waiting.speech, later);
  return card && !(later.length && overtaken(card, from))
    ? carded(card, from)
    : heard(from.last(), later);
}

/** The question they see, and every word heard since. */
function read(from: Sources): Seen | null {
  const now = newest(from);
  const { card, held, seen, later } = now;
  const speech = later.at(-1) ?? now.newest ?? seen;
  if (!speech) return null;
  const text = joinWords(now.text, ...later.map((next) => next.text));
  const words = later.length ? later : [speech];
  return {
    ...(card ? { card } : {}),
    ...(held ? { held } : {}),
    ...pointsAt(held ?? from.waiting()?.speech),
    speech: {
      ...speech,
      text,
      spans: joinedSpans([...(seen ? [seen] : []), ...words]),
    },
    grown: text !== seen?.text,
    adds: !card && words.some(from.adds),
    within: coming(from),
  };
}
const pointsAt = (question?: Question) => ({
  visual: !!question?.visual,
  scope: question?.scope,
});

/** A finalized caption can still be under review or waiting for the next clause. */
function betweenPhrases(from: Sources, { speech, within }: Seen) {
  if (within.length) return { waitingFor: "check" as const };
  const topic = from.waiting();
  return topic?.incomplete && samePhrase(speech, topic.speech)
    ? { waitingFor: "continuation" as const }
    : {};
}

/**
 * The only place that decides what they are asking now, and that tells the
 * windows. The card shows it, and every way of answering sends it.
 */
export function currentQuestion(services: LiveServices, from: Sources) {
  let told = "null";
  let shown = lists();
  function lists() {
    return { suggestions: from.cards(), coming: from.coming() };
  }
  let waits = false;
  function snapshot(): LiveCurrentQuestion | null {
    const pressed = from.pressed();
    const next = read(from);
    const now = next && pressed && from.repeats(next) ? null : next;
    if (!now) return pressed ? { text: "", pressed } : null;
    const { card, speech, adds, within } = now;
    const open = from.open();
    const unfinished = within.some((part) => samePhrase(part, open));
    return {
      text: speech.text,
      heardAt: speech.heardAt,
      ...(card ? { card: card.id } : {}),
      ...(pressed ? { pressed } : {}),
      ...(adds ? { adds } : {}),
      ...(unfinished ? { unfinished } : betweenPhrases(from, now)),
    };
  }
  function tell() {
    waits = false;
    const question = snapshot();
    const next = JSON.stringify(question);
    const now = lists();
    if (now.suggestions !== shown.suggestions || now.coming !== shown.coming)
      services.emit({ type: "suggestions", ...now, question });
    else if (next !== told)
      services.emit({ type: "current-question", question });
    told = next;
    shown = now;
  }
  /** Told once everything that changes together has changed. */
  function refresh() {
    if (!waits) queueMicrotask(tell);
    waits = true;
  }
  return {
    read: () => read(from),
    snapshot,
    refresh,
  };
}
