import type { LiveServices } from "../live-services";
import { plainFailure } from "../plain-failure";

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
