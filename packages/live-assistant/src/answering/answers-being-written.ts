import type { LiveTurn } from "@nestor/contracts";
import type { AnswerRun } from "./answer-run";
import type { AnswerAsk } from "./turn-prompt";

interface Writing {
  readonly run: AnswerRun;
  readonly turn: LiveTurn;
  readonly ask: AnswerAsk;
  /** Of the pictures that may still be sent when it was asked. */
  readonly version: number;
}

/** The answers on screen that are still being written. */
export function answersBeingWritten() {
  const all = new Map<string, Writing>();
  const stop = (which: (one: Writing) => boolean) =>
    [...all.values()].filter(which).forEach(({ run }) => run.stop());
  return {
    add: (one: Writing) => void all.set(one.turn.id, one),
    over(turn: LiveTurn, run: AnswerRun) {
      if (all.get(turn.id)?.run === run) all.delete(turn.id);
    },
    /** With the words it has by now. The store gets them at the end. */
    read: (turn: LiveTurn) => all.get(turn.id)?.run.read() ?? turn,
    newest: () => [...all.values()].at(-1)?.run.read(),
    /** What it was asked with, as a new question about the same. */
    askOf(turnId: string) {
      const one = all.get(turnId);
      if (!one) return null;
      const { ask, turn, version } = one;
      const about = ask.about ?? turn.seq;
      return { ask: { ...ask, id: undefined, about }, version };
    },
    /** A new answer to the same thing takes its place. Others go on. */
    replace: ({ about, question }: AnswerAsk) =>
      stop(
        ({ turn, ask }) =>
          (about !== undefined &&
            (turn.seq === about || ask.about === about)) ||
          (!!ask.question && question.includes(ask.question)),
      ),
    stop: () => stop(() => true),
  };
}
