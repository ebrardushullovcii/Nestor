import type { ListingCard } from "@nestor/contracts";
import { concurrency } from "./search-concurrency";
import type { JobSearchRunnerDeps } from "./job-search-runner-contracts";

/**
 * Related cards' detail reads, one ordered queue per source. Screening the
 * next wave needs only its cards, so no wave or screening batch waits for
 * these reads: they drain at the site's own pace while screening moves on.
 * The cards stay in the durable listing queue until their source settles,
 * which needs every read to finish, so a restart loses none of them.
 */
export function createPipelineReadQueue(
  deps: JobSearchRunnerDeps,
  signal: AbortSignal,
) {
  const readQueues = new Map<string, Promise<void>>();
  const readsInFlight = new Set<Promise<void>>();
  let readError: Error | null = null;
  const maxConcurrentSourceReads = concurrency(deps.concurrency?.sources, 12);
  let activeSourceReads = 0;
  const waitingSourceReads: Array<() => void> = [];
  const acquireSourceReadSlot = () =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new DOMException("Aborted", "AbortError"),
        );
        return;
      }
      if (activeSourceReads < maxConcurrentSourceReads) {
        activeSourceReads++;
        resolve();
        return;
      }
      const onAbort = () => {
        const index = waitingSourceReads.indexOf(grant);
        if (index >= 0) waitingSourceReads.splice(index, 1);
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new DOMException("Aborted", "AbortError"),
        );
      };
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        activeSourceReads++;
        resolve();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      waitingSourceReads.push(grant);
    });
  const releaseSourceReadSlot = () => {
    activeSourceReads = Math.max(0, activeSourceReads - 1);
    const next = waitingSourceReads.shift();
    if (next) next();
  };
  const runWithReadSlot = async (fn: () => Promise<void>) => {
    await acquireSourceReadSlot();
    try {
      signal.throwIfAborted();
      if (readError) return;
      await fn();
    } finally {
      releaseSourceReadSlot();
    }
  };
  const queueReads = (
    cards: readonly ListingCard[],
    read: (cards: readonly ListingCard[]) => Promise<void>,
  ) => {
    if (readError) throw readError;
    const bySource = new Map<string, ListingCard[]>();
    for (const card of cards) {
      const group = bySource.get(card.sourceId) ?? [];
      group.push(card);
      bySource.set(card.sourceId, group);
    }
    for (const [id, group] of bySource) {
      const queued = (readQueues.get(id) ?? Promise.resolve())
        .then(() => {
          signal.throwIfAborted();
          if (readError) return;
          return runWithReadSlot(() => read(group));
        })
        .catch((reason: unknown) => {
          if (signal.aborted) return;
          readError ??=
            reason instanceof Error ? reason : new Error(String(reason));
        });
      readQueues.set(id, queued);
      readsInFlight.add(queued);
      void queued.finally(() => {
        readsInFlight.delete(queued);
        if (readQueues.get(id) === queued) readQueues.delete(id);
      });
    }
  };

  return {
    queueReads,
    readsInFlight,
    checkReadError(this: void) {
      if (readError) throw readError;
    },
  };
}
