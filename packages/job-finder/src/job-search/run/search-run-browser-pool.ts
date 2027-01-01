import { traceEvent } from "@nestor/core/run-trace";
import { AsyncLocalStorage } from "node:async_hooks";
import { concurrency } from "../discovery/search-concurrency";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

// Keep collect and read lanes separate for ordering (so streamed detail
// reads never queue behind a long collection backlog), while strictly
// enforcing the person's shared searchPages cap across both lanes together.

type Entry = {
  start(): void;
  signal: AbortSignal;
  reject(reason: Error): void;
  detach(): void;
};
type HostBucket = { active: number; entries: Entry[] };

type BrowserLane = { hosts: Map<string, HostBucket>; turn: number };
function countQueued(lanes: { read: BrowserLane; collect: BrowserLane }) {
  let total = 0;
  for (const lane of [lanes.read, lanes.collect])
    for (const bucket of lane.hosts.values()) total += bucket.entries.length;
  return total;
}

export function createSearchBrowserPool(deps: JobSearchRunnerDeps) {
  const readBrowserLimit = () =>
    concurrency(deps.concurrency?.browser ?? deps.browserPages?.(), 2);
  const lanes = {
    read: { hosts: new Map<string, HostBucket>(), turn: 0 },
    collect: { hosts: new Map<string, HostBucket>(), turn: 0 },
  };
  let totalActive = 0;
  const idleWaiters: (() => void)[] = [];
  const pumpLane = (lane: { hosts: Map<string, HostBucket>; turn: number }) => {
    const browserLimit = readBrowserLimit();
    const keys = [...lane.hosts.keys()];
    for (
      let checked = 0;
      totalActive < browserLimit && checked < keys.length;
      checked++
    ) {
      const key = keys[(lane.turn + checked) % keys.length]!;
      const bucket = lane.hosts.get(key)!;
      while (
        bucket.entries.length &&
        bucket.active < 1 &&
        totalActive < browserLimit
      ) {
        const entry = bucket.entries.shift()!;
        if (entry.signal.aborted) {
          entry.detach();
          entry.reject(new Error("Cancelled"));
          continue;
        }
        bucket.active++;
        totalActive++;
        entry.start();
      }
    }
    lane.turn = keys.length ? (lane.turn + 1) % keys.length : 0;
  };
  const pump = () => {
    pumpLane(lanes.read);
    pumpLane(lanes.collect);
    if (totalActive === 0 && countQueued(lanes) === 0) {
      for (const resolve of idleWaiters.splice(0)) resolve();
    }
  };
  return {
    get active() {
      return totalActive;
    },
    get queued() {
      return countQueued(lanes);
    },
    wake() {
      pump();
    },
    idle() {
      return totalActive === 0 && countQueued(lanes) === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            idleWaiters.push(resolve);
          });
    },
    run<T>(
      kind: "collect" | "read",
      host: string,
      entrySignal: AbortSignal,
      work: () => Promise<T>,
    ): Promise<T> {
      entrySignal.throwIfAborted();
      const lane = lanes[kind];
      let bucket = lane.hosts.get(host);
      if (!bucket) {
        bucket = { active: 0, entries: [] };
        lane.hosts.set(host, bucket);
      }
      const group = bucket;
      const browserLimit = readBrowserLimit();
      if (totalActive >= browserLimit || group.active >= 1) {
        traceEvent("host_queue_wait", {
          kind: "queued",
          totalLimit: browserLimit,
          perHostLimit: 1,
          active: totalActive,
          hostActive: group.active,
        });
      }
      const runInCallerContext = AsyncLocalStorage.snapshot();
      return new Promise<T>((resolve, reject) => {
        let started = false;
        let settled = false;
        const finish = () => {
          if (settled) return false;
          settled = true;
          entrySignal.removeEventListener("abort", cancel);
          if (started) {
            totalActive--;
            group.active--;
          } else {
            const idx = group.entries.indexOf(entry);
            if (idx >= 0) group.entries.splice(idx, 1);
          }
          pump();
          return true;
        };
        const cancel = () => {
          if (finish())
            reject(
              entrySignal.reason instanceof Error
                ? entrySignal.reason
                : new Error("Cancelled"),
            );
        };
        const entry: Entry = {
          signal: entrySignal,
          reject,
          detach: () => entrySignal.removeEventListener("abort", cancel),
          start: () => {
            started = true;
            runInCallerContext(() => {
              void Promise.resolve()
                .then(() => {
                  entrySignal.throwIfAborted();
                  return work();
                })
                .then(
                  (value) => {
                    if (finish()) resolve(value);
                  },
                  (error: unknown) => {
                    if (finish())
                      reject(
                        error instanceof Error
                          ? error
                          : new Error(String(error)),
                      );
                  },
                );
            });
          },
        };
        entrySignal.addEventListener("abort", cancel, { once: true });
        group.entries.push(entry);
        pump();
      });
    },
  };
}
