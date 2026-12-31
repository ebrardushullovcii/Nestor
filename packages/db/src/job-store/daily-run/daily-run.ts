import { createDailyPreparation } from "./preparation";

import type { JobStore } from "../shared/store";

import { migrateDailyRunCyclePhases } from "./schema";

import { createDailyRunSchedule } from "./schedule";
import { createDailySendUsage } from "./send-usage";
import { createDailyRunCycles } from "./cycles";
import { createDailyRunReport } from "./report";
import { createDailyRunWaves } from "./waves";
import { createDailyRunCandidates } from "./candidates";

export type DailyRunStore = ReturnType<typeof createDailyRunStore>;

/** Persisted SQLite schedule and cycle records for the in-app Daily run scheduler. */
export function createDailyRunStore(store: JobStore) {
  migrateDailyRunCyclePhases(store.db);
  const preparation = createDailyPreparation(store);
  const { readScheduleRow, ensureSingletonRow, ...schedule } =
    createDailyRunSchedule(store);
  const { readLedger, ...sendUsage } = createDailySendUsage(store);
  return {
    ...schedule,
    ...sendUsage,
    ...createDailyRunCycles(store, {
      readScheduleRow,
      ensureSingletonRow,
      preparation,
    }),
    ...createDailyRunReport(store, { preparation }),
    ...createDailyRunWaves(store, { preparation }),
    ...createDailyRunCandidates(store, { readLedger }),
  };
}
