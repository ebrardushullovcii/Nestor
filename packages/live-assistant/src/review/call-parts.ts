import type { LiveAnswerModel } from "@nestor/ai-providers";
import { LIVE_ANSWER_WINDOW } from "@nestor/contracts";
import { answerFitting } from "../answering/fit-retry";
import { splitCall, type CallRow } from "./call-text";

export interface CallPart<Row, T> {
  readonly rows: readonly Row[];
  readonly number: number;
  readonly of: number;
  /** Room for everything beside the conversation, in characters. */
  readonly room: number;
  /** What came of the parts before this one. */
  readonly before?: T;
}

/**
 * A call that fits the model's window goes in one request. A longer one goes
 * in parts, one after the other, so that its end counts as much as its start.
 */
export function readCall<Row extends CallRow, T>(
  { model, signal }: { model: LiveAnswerModel; signal: AbortSignal },
  rows: readonly Row[],
  read: (part: CallPart<Row, T>) => Promise<T>,
): Promise<T> {
  return answerFitting(
    async ({ share }) => {
      const window = (model.contextWindowTokens ?? 128_000) * share;
      const { chars } = LIVE_ANSWER_WINDOW.forModel(window);
      const [first = [], ...later] = splitCall(rows, chars / 2);
      const same = { of: later.length + 1, room: chars / 2 };
      let before = await read({ ...same, rows: first, number: 1 });
      for (const [i, part] of later.entries()) {
        signal.throwIfAborted();
        before = await read({ ...same, rows: part, number: i + 2, before });
      }
      return before;
    },
    { signal, again: () => true },
  );
}
