import { leftOpen, soundsLikeRequest } from "../transcription/phrase-end";
import { speechGapMs, type Utterance } from "../transcription/their-phrases";
import type { Intent } from "./question-intent";
import type { Question, Topic } from "./question-topics";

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

/** What they said, behind the question it belongs to. */
export function combine(
  speech: Utterance,
  intent: Intent,
  topic: Topic | null,
): Question {
  const { rest, ...words } = speech;
  const next = alone(words, intent);
  const asked = rest?.asked;
  if (!topic)
    return asked
      ? { ...next, ...joined(asked, next.text), update: true }
      : next;
  const { speech: before, sent } = topic;
  return {
    ...next,
    ...(sent ? {} : doubts(before)),
    ...joined(asked ?? before.text, next.text),
    plain: next.plain || before.plain,
    update: sent || before.update,
    scope: next.scope ?? before.scope,
    visual: next.visual || before.visual,
  };
}
const joined = (before: string, text: string) => ({
  continued: true,
  text: (before + " " + text).slice(-16000),
});

/** "Imagine a slow service." is for the next question, not the last one. */
const cutOffSoon = (kind: Intent["kind"], text: string, gap: number) =>
  kind === "wait" && gap <= CUT_OFF_MS && leftOpen(text);

export function belongs(
  topic: Topic,
  speech: Utterance,
  { kind, answering }: Intent & { answering: boolean },
) {
  if (speech.rest?.asked) return true;
  if (topic.incomplete) return kind === "continue" || kind === "wait";
  // A whole question stands on its own. Joined to an older one it would be
  // answered about the wrong thing, with the wrong picture.
  const whole = soundsLikeRequest(speech.text);
  const adds = !whole && kind === "continue";
  // Only words that change the task reach a person who is already answering.
  if (adds || answering) return adds;
  const gap = speechGapMs(topic.speech, speech);
  if (gap <= SAME_BREATH_MS) return !topic.sent || !whole;
  return !topic.sent && !whole && cutOffSoon(kind, speech.text, gap);
}
