import type { LiveAnswerModel } from "@nestor/ai-providers";
import { LIVE_ANSWER_WINDOW } from "@nestor/contracts";
import { plainFailure } from "../plain-failure";
import type { LiveServices } from "../ports";
import { answerFitting } from "../prompt/retry-smaller";
import { type CallRow, splitCall } from "./call-text";

interface Work<T> {
  readonly write: (signal: AbortSignal) => Promise<T>;
  readonly save: (result: T) => void;
  /** The earlier result stays; only the reason is saved beside it. */
  readonly failed: (reason: string) => void;
}

/** Something the AI writes about finished calls, once at a time for each. A cancelled one saves nothing. */
export function callRuns({ emit }: Pick<LiveServices, "emit">) {
  const running = new Map<string, AbortController>();
  const refresh = () => emit({ type: "history" });
  async function run<T>(work: Work<T>, signal: AbortSignal) {
    try {
      const result = await work.write(signal);
      if (!signal.aborted) work.save(result);
    } catch (error) {
      if (!signal.aborted) work.failed(plainFailure(error));
    }
  }
  function cancel(id: string) {
    running.get(id)?.abort();
    running.delete(id);
  }
  return {
    pending: (id: string) => running.has(id),
    start<T>(id: string, work: Work<T>) {
      if (running.has(id)) return;
      const controller = new AbortController();
      running.set(id, controller);
      refresh();
      void run(work, controller.signal)
        .catch((error: unknown) => console.error("[Live Assistant]", error))
        .then(() => {
          if (controller.signal.aborted) return;
          running.delete(id);
          refresh();
        });
    },
    cancel,
    shutdown: () => {
      for (const id of running.keys()) cancel(id);
    },
  };
}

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
