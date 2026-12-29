import { joinedSpans } from "../transcription/question-sound";
import {
  asksBefore,
  leftOpen,
  needsCompletion,
  soundsLikeRequest,
  wholeBefore,
} from "../language/phrase-end";
import {
  type Intent,
  type Question,
  speechGapMs,
  type Topic,
  type Utterance,
} from "../language/speech";

/** Said in the same breath as the question before it, whatever it is. */
const SAME_BREATH_MS = 3000;
/** A sentence cut off this soon after a question is still about it. */
const CUT_OFF_MS = 8000;

/** What they said as a question of its own. */
function alone(words: Utterance, intent: Intent): Question {
  return {
    ...words,
    plain: soundsLikeRequest(words.text),
    continued: false,
    update: false,
    scope: intent.scope,
    visual: intent.visual,
  };
}

/** What a person has to look at first stays so, whatever is added. */
const doubts = ({ unclear, mixed }: Question) => ({
  ...(unclear ? { unclear } : {}),
  ...(mixed ? { mixed } : {}),
});

/** Only revise the same person's exact prior question. An edited card,
 * a question read aloud by someone else and the saved lines keep their words. */
function priorQuestion(
  before: Question,
  speech: Utterance,
  revision: Utterance["revision"],
) {
  if (speech.rest?.asked) return { text: speech.rest.asked };
  return revision &&
    revision.before === before.text &&
    !before.mixed &&
    !speech.mixed &&
    before.speakerName === speech.speakerName
    ? { text: revision.revised, revises: before.utteranceId }
    : { text: before.text };
}

/** What they said, behind the question it belongs to. */
export function combine(
  speech: Utterance,
  intent: Intent,
  topic: Topic | null,
): Question {
  const { rest, revision, ...words } = speech;
  const next = alone(words, intent);
  const asked = rest?.asked;
  if (!topic)
    return asked
      ? { ...next, ...joined(asked, next.text), update: true }
      : { ...next, ...(rest ? { behind: rest.after } : {}) };
  const { speech: before, sent } = topic;
  const previous = priorQuestion(before, speech, revision);
  return {
    ...next,
    ...(sent ? {} : doubts(before)),
    ...previous,
    spans: joinedSpans([before, next]),
    ...joined(previous.text, next.text, topic.incomplete),
    plain: next.plain || before.plain,
    update: sent || before.update,
    scope: next.scope ?? before.scope,
    visual: next.visual || before.visual,
  };
}
const joined = (before: string, text: string, incomplete = false) => ({
  continued: true,
  // A pause can produce "Can you explain? How ...". Keep the transcript
  // intact but give the answer model and checklist a single request.
  text: [
    incomplete && needsCompletion(before)
      ? before.replace(/[.?!]+$/u, "")
      : before,
    text,
  ]
    .join(" ")
    .slice(-16000),
});

interface Between {
  /** The person is answering it aloud. */
  readonly answering: boolean;
  /** Its answer is on screen. */
  readonly seen: boolean;
  /** The person has said something to it. */
  readonly replied: boolean;
}

/**
 * A whole question stands on its own. Joined to an older one it would be
 * answered about the wrong thing, with the wrong picture. In the same breath
 * "Technical mistake you made." only sounds like one.
 */
const isWhole = ({ kind, replied, seen }: Intent & Between, text: string) =>
  soundsLikeRequest(text) || (kind === "new" && (seen || replied));

/** Once a question is dealt with, "Imagine a slow service." is for the next one. */
const begins = (on: Intent & Between, text: string) =>
  isWhole(on, text) || (on.kind === "wait" && !leftOpen(text));

/** Nobody has dealt with it yet. */
const untouched = ({ seen, replied }: Between) => !seen && !replied;

/** It is no addition, but said so soon after the question that it goes with it. */
function saidWithIt(topic: Topic, speech: Utterance, on: Intent & Between) {
  const { text } = speech;
  const gap = speechGapMs(topic.speech, speech);
  // Two questions in one breath go out as one.
  if (gap <= SAME_BREATH_MS) return untouched(on) || !begins(on, text);
  const cutOff = on.kind === "wait" && !begins(on, text);
  return cutOff && !topic.sent && gap <= CUT_OFF_MS;
}

export function belongs(topic: Topic, speech: Utterance, on: Intent & Between) {
  const { kind, answering } = on;
  if (speech.rest?.asked) return true;
  // What they broke off behind a question that is dealt with, a new one leaves.
  const over = !untouched(on) && asksBefore(topic.speech.text);
  if (topic.incomplete && !(over && begins(on, speech.text)))
    return kind === "continue" || kind === "wait";
  const adds = kind === "continue" && !isWhole(on, speech.text);
  // Only words that change the task reach a person who is already answering.
  return adds || (!answering && saidWithIt(topic, speech, on));
}

/** They broke off, and nothing before that was already a whole question, or whole and more for the one that was asked. */
export const cutOff = ({ kind }: Intent, { text, rest }: Utterance) =>
  kind === "wait" && !(rest?.asked ? wholeBefore(text) : asksBefore(text));
