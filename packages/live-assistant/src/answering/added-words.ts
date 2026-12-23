import type { AnswerAsk } from "./answer-pipeline";
import type { pressing, SendDeps } from "./pressed-question";
import { sendOut } from "./send-out";
import type { Question } from "./topic-list";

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
  const growing = (question: Question) =>
    awake() && !coming.pressed() && !question.unclear && !question.mixed
      ? pressed.growing(question)
      : undefined;
  function again(
    question: Question,
    { ask: before, at }: { ask: AnswerAsk; at: number },
  ) {
    const { visual, scope } = question;
    const now = { speech: question, visual, scope, grown: true, within: [] };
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
    pressedFor: ({ text }: Question) => {
      const held = deps.image.auto.pressed()?.text;
      return held && text.startsWith(held)
        ? "waiting"
        : pressed.pressedFor(text);
    },
    canGrow: (question: Question) => !!growing(question),
    grow(question: Question) {
      const before = growing(question);
      // When it can't go out it is on a card again, like after any press.
      if (before) void again(question, before).catch(() => undefined);
      return !!before;
    },
  };
}
