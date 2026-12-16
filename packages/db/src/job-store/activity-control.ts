import {
  JobFinderActivityControlSchema,
  type JobFinderActivityControl,
} from "@nestor/contracts";
import type { JobStore } from "./job-store";

/** Whether background work is paused; no row means it runs. */
export const ACTIVITY_CONTROL_SCHEMA = `
CREATE TABLE IF NOT EXISTS activity_control(id INTEGER PRIMARY KEY CHECK(id=1),paused INTEGER NOT NULL,paused_at TEXT,reason TEXT,pause_behavior TEXT);
`;

const INSERT_CONTROL = `INSERT INTO activity_control(id,paused,paused_at,reason,pause_behavior) VALUES(1,?,?,?,?)`;

// The profile service and Daily use separate handles to the same workspace.
const listeners = new WeakMap<JobStore, Set<() => void>>();

function controlRow(control: JobFinderActivityControl) {
  const row = JobFinderActivityControlSchema.parse(control);
  return [
    row.paused ? 1 : 0,
    row.pausedAt,
    row.reason,
    row.pauseBehavior ?? null,
  ] as const;
}

export function createActivityControlStore(store: JobStore) {
  const { sql } = store;
  return {
    onChange(listener: () => void): () => void {
      const current = listeners.get(store) ?? new Set<() => void>();
      listeners.set(store, current);
      current.add(listener);
      return () => current.delete(listener);
    },
    read(): JobFinderActivityControl {
      const row = sql(
        "SELECT paused,paused_at,reason,pause_behavior FROM activity_control WHERE id=1",
      ).get();
      return JobFinderActivityControlSchema.parse(
        row
          ? {
              paused: row.paused === 1,
              pausedAt: row.paused_at,
              reason: row.reason,
              ...(row.pause_behavior
                ? { pauseBehavior: row.pause_behavior }
                : {}),
            }
          : {},
      );
    },
    save(control: JobFinderActivityControl): void {
      sql(
        `${INSERT_CONTROL}
        ON CONFLICT(id) DO UPDATE SET paused=excluded.paused,paused_at=excluded.paused_at,reason=excluded.reason,pause_behavior=excluded.pause_behavior`,
      ).run(...controlRow(control));
      for (const listener of listeners.get(store) ?? []) listener();
    },
  };
}

/**
 * Kept while a reset runs. Neither the repository reset nor the job-store
 * clear lowers it; the whole reset's caller does, as its very last step.
 */
export const RESET_IN_PROGRESS_PAUSE: JobFinderActivityControl = {
  paused: true,
  pausedAt: null,
  reason:
    "Reset everything didn't finish. Restart Nestor to finish it, then resume.",
};
