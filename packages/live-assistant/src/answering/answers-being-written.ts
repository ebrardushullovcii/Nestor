import type { LiveTurn } from "@nestor/contracts";
import { hasQuestion } from "./same-question";
import type { AnswerRun } from "./answer-run";
import type { AnswerAsk } from "./turn-prompt";

export interface Writing {
  readonly run: AnswerRun;
  readonly turn: LiveTurn;
  readonly ask: AnswerAsk;
  /** Of the pictures that may still be sent when it was asked. */
  readonly version: number;
}

/** Failed answers whose question can still get the end of its sentence. */
const FAILED = 4;

/** What it was asked with, as a new question about the same. */
const same = ({ ask, turn }: Writing): AnswerAsk => ({
  ...ask,
  about: ask.about ?? turn.seq,
});

/** The answers on screen that are still being written. */
export function answersBeingWritten() {
  const all = new Map<string, Writing>();
  let failed: readonly AnswerRun[] = [];
  const stop = (which: (one: Writing) => boolean) =>
    [...all.values()].filter(which).forEach(({ run }) => run.stop());
  return {
    add: (one: Writing) => void all.set(one.turn.id, one),
    over(turn: LiveTurn, run: AnswerRun) {
      if (all.get(turn.id)?.run === run) all.delete(turn.id);
      if (turn.status === "failed") failed = [run, ...failed].slice(0, FAILED);
    },
    /** What changes on screen now that a sentence is over. */
    completed: () =>
      [...[...all.values()].map(({ run }) => run), ...failed].flatMap(
        (run) => run.completed() ?? [],
      ),
    /** With the words it has by now. The store gets them at the end. */
    read: (turn: LiveTurn) => all.get(turn.id)?.run.read() ?? turn,
    newest: () => [...all.values()].at(-1)?.run.read(),
    /** The place in the call of the first of them, or Infinity. */
    oldest: () => Math.min(...[...all.values()].map(({ turn }) => turn.seq)),
    /** To ask it once more, with the words it has by now. */
    askOf(turnId: string) {
      const one = all.get(turnId);
      if (!one) return null;
      const { question } = one.run.read();
      const ask = { ...same(one), question, id: undefined };
      return { ask, version: one.version };
    },
    /** To ask it with other words, while it has no word yet. */
    waiting: (turnId: string) => {
      const one = all.get(turnId);
      return one && !one.run.read().answer
        ? { ask: same(one), version: one.version }
        : null;
    },
    /** A new answer to the same thing takes its place. Others go on. */
    replace: ({ about, question }: Pick<AnswerAsk, "question" | "about">) =>
      stop(
        ({ turn, ask }) =>
          (about !== undefined &&
            (turn.seq === about || ask.about === about)) ||
          (!!ask.question && hasQuestion(question, ask.question)),
      ),
    asks: (questions: readonly string[]) =>
      [...all.values()].some(({ run }) =>
        questions.some((one) => hasQuestion(run.read().question, one)),
      ),
    get: (turnId: string | undefined) => all.get(turnId ?? ""),
    stop() {
      stop(() => true);
      failed = [];
    },
  };
}
