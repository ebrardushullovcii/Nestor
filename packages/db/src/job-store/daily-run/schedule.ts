import {
  DEFAULT_DAILY_RUN_POSTED_WITHIN,
  DEFAULT_DAILY_RUN_TIME_LOCAL,
  DailyRunCadenceSchema,
  DailyRunPostedWithinSchema,
  DailyRunTimeLocalSchema,
  type DailyRunSchedule,
} from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import {
  type ScheduleRow,
  toSchedule,
  type SaveDailyRunSchedulePatch,
} from "./records";

/** When the daily run starts and what it may do. */
export function createDailyRunSchedule(store: JobStore) {
  const { sql } = store;

  const ensureSingletonRow = () => {
    sql(
      `INSERT OR IGNORE INTO daily_run_schedule (id, enabled, cadence, time_local, updated_at)
       VALUES (1, 0, 'daily', ?, 0)`,
    ).run(DEFAULT_DAILY_RUN_TIME_LOCAL);
  };

  const readScheduleRow = (): ScheduleRow | undefined => {
    ensureSingletonRow();
    return sql(
      `SELECT enabled, cadence, time_local, daily_send_cap, min_fit, posted_within, next_run_at, last_run_at, active_cycle_id
       FROM daily_run_schedule WHERE id = 1`,
    ).get() as ScheduleRow | undefined;
  };

  return {
    ensureSingletonRow,
    readScheduleRow,
    readSchedule(): DailyRunSchedule {
      return toSchedule(readScheduleRow());
    },

    readScheduleRaw(): {
      schedule: DailyRunSchedule;
      nextRunAtMs: number | null;
      lastRunAtMs: number | null;
    } {
      const row = readScheduleRow();
      return {
        schedule: toSchedule(row),
        nextRunAtMs: row?.next_run_at ?? null,
        lastRunAtMs: row?.last_run_at ?? null,
      };
    },

    saveSchedule(
      patch: SaveDailyRunSchedulePatch,
      nowMs = Date.now(),
    ): DailyRunSchedule {
      return store.transaction(() => {
        const current = readScheduleRow();
        const enabled =
          patch.enabled !== undefined
            ? patch.enabled
              ? 1
              : 0
            : (current?.enabled ?? 0);
        const cadence = DailyRunCadenceSchema.parse(
          patch.cadence ?? current?.cadence ?? "daily",
        );
        const timeLocal = DailyRunTimeLocalSchema.parse(
          patch.timeLocal ??
            current?.time_local ??
            DEFAULT_DAILY_RUN_TIME_LOCAL,
        );
        const dailySendCap =
          patch.dailySendCap !== undefined
            ? patch.dailySendCap
            : (current?.daily_send_cap ?? null);
        const minFit =
          patch.minFit !== undefined
            ? patch.minFit
            : (current?.min_fit ?? null);
        const currentPostedWithin = DailyRunPostedWithinSchema.safeParse(
          current?.posted_within,
        );
        const postedWithin = DailyRunPostedWithinSchema.parse(
          patch.postedWithin ??
            (currentPostedWithin.success
              ? currentPostedWithin.data
              : DEFAULT_DAILY_RUN_POSTED_WITHIN),
        );
        const nextRunAt =
          patch.nextRunAtMs !== undefined
            ? patch.nextRunAtMs
            : (current?.next_run_at ?? null);
        const lastRunAt =
          patch.lastRunAtMs !== undefined
            ? patch.lastRunAtMs
            : (current?.last_run_at ?? null);
        const activeCycleId =
          patch.activeCycleId !== undefined
            ? patch.activeCycleId
            : (current?.active_cycle_id ?? null);

        sql(
          `UPDATE daily_run_schedule
           SET enabled = ?, cadence = ?, time_local = ?, daily_send_cap = ?, min_fit = ?,
               posted_within = ?, next_run_at = ?, last_run_at = ?, active_cycle_id = ?, updated_at = ?
           WHERE id = 1`,
        ).run(
          enabled,
          cadence,
          timeLocal,
          dailySendCap,
          minFit,
          postedWithin,
          nextRunAt,
          lastRunAt,
          activeCycleId,
          nowMs,
        );
        return toSchedule(readScheduleRow());
      });
    },
  };
}
