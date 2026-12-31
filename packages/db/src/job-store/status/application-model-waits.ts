import type { ApplicationModelWait } from "@nestor/contracts";

import type { JobStore } from "../shared/store";

type Wait = { attempt: number; wait: ApplicationModelWait };

/**
 * What each running Apply attempt's AI request is waiting on, in memory
 * only: it describes a live request and means nothing after a restart.
 */
const waits = new WeakMap<JobStore, Map<number, Wait>>();

export function applicationModelWaits(store: JobStore): Map<number, Wait> {
  let map = waits.get(store);
  if (!map) {
    map = new Map();
    waits.set(store, map);
  }
  return map;
}

/**
 * The wait to show for a row, only while Apply fills in its form: sending
 * and receipt checks keep their own words.
 */
export function modelWaitFor(
  store: JobStore,
  row: {
    id: number | null;
    state: string | null;
    attempt?: number | null;
    receiptCheckPending?: boolean | number;
  },
): { modelWait: ApplicationModelWait } | Record<string, never> {
  if (row.id === null || row.state !== "running" || row.receiptCheckPending)
    return {};
  const wait = waits.get(store)?.get(row.id);
  if (!wait || (row.attempt != null && row.attempt !== wait.attempt)) return {};
  return { modelWait: wait.wait };
}
