import type { AnswerAsk } from "./answer-pipeline";
import type { pressing, SendDeps } from "./pressed-question";
import { sendOut } from "./send-out";
import type { Utterance } from "../transcription/their-phrases";
import type { Question, Topic } from "./topic-list";
import { hasQuestion } from "./same-question";

/**
 * What they add before a pressed answer has a word goes with it: the same press
 * asks all of it anew, with the picture it had. Later words wait on a card.
 */
export function addedWords(
  deps: SendDeps,
  pressed: ReturnType<typeof pressing>,
) {
  const { answers, coming, awake } = deps;
  /** Nothing goes out in Pause, a newer press isn't disturbed, and a person looks at doubtful words first. */
  function growing(question: Question, topic: Topic) {
    if (!awake() || question.unclear || question.mixed) return;
    const before = pressed.growing(topic);
    return before && !coming.pressedSince(before.at) ? before : undefined;
  }
  function again(
    question: Question,
    { ask: before, at }: { ask: AnswerAsk; at: number },
    within: readonly Utterance[],
  ) {
    const { visual, scope } = question;
    const now = { speech: question, visual, scope, grown: true, within };
    const { text, utteranceId } = question;
    const heard = before.heard ? text : null;
    const ask = { ...before, question: text, heard, utteranceId };
    answers.replace(ask);
    return coming.press((by) => {
      const press = { ...by, at, grown: true };
      const take = () => pressed.ofAll(press, now);
      const look = before.images.length ? undefined : now;
      return sendOut(deps, ask, { look, take, press });
    });
  }
  return {
    /** Whether the answer to it has begun. Undefined when nobody pressed for it. */
    pressedFor: (topic: Topic) => {
      const held = deps.image.auto.pressed()?.text;
      return held && hasQuestion(topic.speech.text, held)
        ? "waiting"
        : pressed.pressedFor(topic);
    },
    canGrow: (question: Question, topic: Topic | null) =>
      !!topic && !!growing(question, topic),
    /** False when no press can take it any more. */
    grow: (
      question: Question,
      topic: Topic | null,
      within: readonly Utterance[] = [],
    ) => {
      const before = topic && growing(question, topic);
      // When it can't go out it is on a card again, like after any press.
      if (before) void again(question, before, within).catch(() => undefined);
      return !!before;
    },
  };
}
