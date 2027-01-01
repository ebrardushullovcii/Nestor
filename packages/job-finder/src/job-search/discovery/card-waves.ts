import type { ListingCard } from "@nestor/contracts";
import { abortable } from "./search-concurrency";
import { reportSelfLimitHit } from "@nestor/core";

interface CardWaveQueue {
  push(cards: readonly ListingCard[]): void;
  counts(): [string, number][];
  take(sourceId: string, size: number): ListingCard[];
  complete(cards: readonly ListingCard[]): void;
  /** Removes these waiting cards of one source; returns the URLs removed. */
  drop(sourceId: string, urls: readonly string[]): string[];
}

/** Bounded, serial waves per source; a slow source must not hold healthy ones. */
export function createCardWaves(
  signal: AbortSignal,
  consume: (cards: ListingCard[]) => Promise<void>,
  concurrency = 1,
  durable?: CardWaveQueue,
) {
  const pending: ListingCard[] = [];
  const queue = durable ?? createMemoryCardQueue(pending);
  const pendingCount = () =>
    queue.counts().reduce((n, [, count]) => n + count, 0);
  const space: (() => void)[] = [];
  const checkpoints: { targets: Map<string, number>; resolve(): void }[] = [];
  const queued = new Map<string, number>(queue.counts());
  const consumed = new Map<string, number>();
  const active = new Map<string, Promise<void>>();
  const limit = Math.max(1, Math.floor(concurrency));
  const state: CardWaveState = {
    flushing: 0,
    timer: null,
    waitingSourceId: null,
    draining: false,
    error: null,
  };
  const checkError = () => {
    if (state.error) throw state.error;
  };
  const completed = (targets: Map<string, number>) =>
    [...targets].every(
      ([source, target]) => (consumed.get(source) ?? 0) >= target,
    );
  const releaseCheckpoints = () => {
    for (let index = checkpoints.length - 1; index >= 0; index--) {
      const checkpoint = checkpoints[index]!;
      if (completed(checkpoint.targets) || state.error || signal.aborted) {
        checkpoints.splice(index, 1);
        checkpoint.resolve();
      }
    }
  };
  const pump = createWavePump(state, {
    signal,
    consume,
    queue,
    pending,
    pendingCount,
    space,
    active,
    limit,
    consumed,
    releaseCheckpoints,
  });
  const abort = () => pump();
  signal.addEventListener("abort", abort, { once: true });
  return {
    async push(cards: readonly ListingCard[]) {
      if (cards.length === 0) {
        state.waitingSourceId = null;
        pump(); // Also starts durable work restored after a crash.
        return;
      }
      for (let index = 0; index < cards.length; index += 400) {
        signal.throwIfAborted();
        checkError();
        // Production queues persist before acknowledging acceptance and read
        // only active waves into memory. They never wait for another source's
        // screening inside a browser tool's connection-idle boundary.
        while (!durable && pendingCount() >= 2000) {
          reportSelfLimitHit({
            limit: "card_wave_pending",
            kind: "count",
            value: 2000,
            where: "job-finder/createCardWaves",
          });
          await abortable(
            new Promise<void>((resolve) => space.push(resolve)),
            signal,
          );
          checkError();
        }
        signal.throwIfAborted();
        const chunk = cards.slice(index, index + 400);
        queue.push(chunk);
        let touchesWaiting = state.waitingSourceId === null;
        for (const card of chunk) {
          queued.set(card.sourceId, (queued.get(card.sourceId) ?? 0) + 1);
          if (card.sourceId === state.waitingSourceId) touchesWaiting = true;
        }
        if (
          state.draining ||
          state.flushing ||
          state.timer === null ||
          active.size >= limit ||
          touchesWaiting
        ) {
          pump();
        }
      }
    },
    /** Removes waiting cards of one source; cards already in a wave finish. */
    drop(sourceId: string, urls: readonly string[]): string[] {
      const removed = queue.drop(sourceId, urls);
      if (removed.length) {
        queued.set(sourceId, (queued.get(sourceId) ?? 0) - removed.length);
        state.waitingSourceId = null;
        releaseCheckpoints();
        pump();
      }
      return removed;
    },
    /** Snapshot accepted work. Quick waits only for its own source's cards. */
    async checkpoint(sourceId?: string) {
      signal.throwIfAborted();
      checkError();
      const targets =
        sourceId === undefined
          ? new Map(queued)
          : new Map([[sourceId, queued.get(sourceId) ?? 0]]);
      if (completed(targets)) return;
      state.flushing++;
      state.waitingSourceId = null;
      try {
        const done = new Promise<void>((resolve) =>
          checkpoints.push({ targets, resolve }),
        );
        pump();
        await abortable(done, signal);
        checkError();
      } finally {
        state.flushing--;
      }
    },
    async drain() {
      state.draining = true;
      state.waitingSourceId = null;
      try {
        pump();
        while (active.size || pendingCount()) {
          // A durable backlog stays queued on failure or abort. The pump
          // cannot take another batch until a new runner owns that queue.
          signal.throwIfAborted();
          checkError();
          if (active.size)
            await abortable(Promise.race(active.values()), signal);
          else pump();
        }
        checkError();
      } finally {
        if (state.timer) clearTimeout(state.timer);
        state.timer = null;
        signal.removeEventListener("abort", abort);
      }
    },
  };
}

function createMemoryCardQueue(pending: ListingCard[]): CardWaveQueue {
  return {
    push(cards) {
      pending.push(...cards);
    },
    counts() {
      const counts = new Map<string, number>();
      for (const card of pending)
        counts.set(card.sourceId, (counts.get(card.sourceId) ?? 0) + 1);
      return [...counts];
    },
    take(sourceId, size) {
      const batch: ListingCard[] = [];
      for (let index = 0; index < pending.length && batch.length < size; ) {
        if (pending[index]!.sourceId === sourceId)
          batch.push(...pending.splice(index, 1));
        else index++;
      }
      return batch;
    },
    complete() {},
    drop(sourceId, urls) {
      const remove = new Set(urls);
      const removed: string[] = [];
      for (let index = pending.length - 1; index >= 0; index--) {
        const card = pending[index]!;
        if (card.sourceId === sourceId && remove.has(card.url)) {
          pending.splice(index, 1);
          removed.push(card.url);
        }
      }
      return removed;
    },
  };
}

interface CardWaveState {
  flushing: number;
  timer: ReturnType<typeof setTimeout> | null;
  waitingSourceId: string | null;
  draining: boolean;
  error: Error | null;
}

interface WavePumpInputs {
  signal: AbortSignal;
  consume: (cards: ListingCard[]) => Promise<void>;
  queue: CardWaveQueue;
  pending: ListingCard[];
  pendingCount: () => number;
  space: (() => void)[];
  active: Map<string, Promise<void>>;
  limit: number;
  consumed: Map<string, number>;
  releaseCheckpoints: () => void;
}

function createWavePump(
  state: CardWaveState,
  {
    signal,
    consume,
    queue,
    pending,
    pendingCount,
    space,
    active,
    limit,
    consumed,
    releaseCheckpoints,
  }: WavePumpInputs,
) {
  const pump = (force = false) => {
    if (signal.aborted || state.error) {
      pending.length = 0;
      state.waitingSourceId = null;
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      for (const resolve of space.splice(0)) resolve();
      releaseCheckpoints();
      return;
    }
    if (active.size >= limit) {
      if (pendingCount())
        reportSelfLimitHit({
          limit: "card_wave_concurrency",
          kind: "concurrency",
          value: limit,
          where: "job-finder/createCardWaves",
        });
      return;
    }
    const counts = queue.counts();
    if (counts.length === 0) {
      state.waitingSourceId = null;
      return;
    }
    let index = 0;
    while (active.size < limit) {
      let entry: [string, number] | undefined;
      while (index < counts.length) {
        const candidate = counts[index++]!;
        if (!active.has(candidate[0])) {
          entry = candidate;
          break;
        }
      }
      if (!entry) {
        state.waitingSourceId = null;
        return;
      }
      const [source, count] = entry;
      if (!state.draining && !state.flushing && !force && count < 400) {
        state.waitingSourceId = source;
        state.timer ??= setTimeout(() => {
          state.timer = null;
          state.waitingSourceId = null;
          pump(true);
        }, 400);
        return;
      }
      state.waitingSourceId = null;
      const batch = queue.take(source, 400);
      for (const resolve of space.splice(0)) resolve();
      const work = Promise.resolve()
        .then(async () => {
          await consume(batch);
          signal.throwIfAborted();
          queue.complete(batch);
        })
        .catch((reason: unknown) => {
          state.error =
            reason instanceof Error ? reason : new Error(String(reason));
        })
        .finally(() => {
          consumed.set(source, (consumed.get(source) ?? 0) + batch.length);
          active.delete(source);
          state.waitingSourceId = null;
          releaseCheckpoints();
          pump();
        });
      active.set(source, work);
    }
  };
  return pump;
}
