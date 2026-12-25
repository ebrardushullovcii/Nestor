import type { LiveTurn } from "@nestor/contracts";
import { hasQuestion } from "./same-question";
import type { SendDeps } from "./pressed-question";
import type { Question, Topic } from "./topic-list";

type Parts = Omit<
  SendDeps,
  "phrase" | "read" | "caughtUp" | "sessionId" | "awake"
>;

/**
 * Stops the newest answer they see on its way: the last box. Pressed again, the
 * one before it. A question that nothing was written for is on a card again,
 * and nothing answers it by itself.
 */
export function stopAnswer(parts: Parts) {
  const { answers, coming, image, thread } = parts;
  // The press puts its own question back.
  const next = coming.stop(!!answers.writing());
  if (next) thread.stopped(next);
  const id = next?.id ?? answers.writing()?.id;
  const turn = answers.stop(id);
  const topic = turn && thread.stopped(turn);
  // What they can't see yet goes on, unless it adds to that one.
  image.auto.halt((one) => one.id === id || thread.addsToStopped(one.question));
  if (turn && waits(parts, turn, topic)) {
    // The person's edit stays.
    const asIs = turn.sentAs === "edited" ? undefined : topic?.speech;
    const question = asIs ?? asQuestion(turn);
    const card =
      cardOf(parts, turn, topic) ??
      image.card(question, undefined, { passed: false });
    thread.toCard(question, card);
  }
  coming.changed();
}

/** They asked it aloud, and no words of an answer to it came since, nor to what it grew to. */
function waits({ answers }: Parts, turn: LiveTurn, topic: Topic | undefined) {
  const { heardAt = "", text = turn.question } = topic?.speech ?? {};
  const asked = [turn.question, text];
  if (!turn.heard || topic?.dismissed) return false;
  return !answers.answered(turn, asked, heardAt);
}

/** The card it is on by now, also with what they add to it at this moment. */
function cardOf(
  { suggestions, thread }: Parts,
  { question }: LiveTurn,
  topic: Topic | undefined,
) {
  const early = thread.early();
  const card = topic && early?.topic === topic ? early.card : topic?.card;
  const on = suggestions
    .list()
    .find(({ id, text }) => id === card || hasQuestion(text, question));
  return on?.id;
}

/** From so long ago that only its turn still knows it. */
const asQuestion = (turn: LiveTurn): Question => ({
  utteranceId: turn.utteranceId ?? turn.id,
  text: turn.question,
  heardAt: turn.createdAt,
  visual: false,
  continued: false,
  plain: true,
  update: false,
});
