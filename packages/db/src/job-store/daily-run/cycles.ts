import {
  DailyRunCycleStatusSchema,
  DailyRunPhaseSchema,
  DailyRunTriggerSchema,
  type DailyRunCycle,
  type DailyRunTrigger,
} from "@nestor/contracts";
import { randomUUID } from "node:crypto";
import type { createDailyPreparation } from "./preparation";
import type { JobStore } from "../shared/store";
import {
  type CycleRow,
  toCycle,
  type UpdateDailyRunCyclePatch,
} from "./records";
import type { createDailyRunSchedule } from "./schedule";

/** One day's run from start to finish. */
export function createDailyRunCycles(
  store: JobStore,
  {
    readScheduleRow,
    ensureSingletonRow,
    preparation,
  }: {
    readScheduleRow: ReturnType<
      typeof createDailyRunSchedule
    >["readScheduleRow"];
    ensureSingletonRow: ReturnType<
      typeof createDailyRunSchedule
    >["ensureSingletonRow"];
    preparation: ReturnType<typeof createDailyPreparation>;
  },
) {
  const { sql } = store;

  const getCycle = (id: string): DailyRunCycle | null => {
    const row = sql("SELECT * FROM daily_run_cycles WHERE id = ?").get(id) as
      | CycleRow
      | undefined;
    return row ? toCycle(row) : null;
  };

  return {
    getCycle,

    getActiveCycle(): DailyRunCycle | null {
      const activeId = readScheduleRow()?.active_cycle_id;
      return activeId ? getCycle(activeId) : null;
    },

    getLastCycle(): DailyRunCycle | null {
      const row = sql(
        `SELECT * FROM daily_run_cycles
         WHERE status IN ('completed', 'stopped', 'failed')
         ORDER BY started_at DESC LIMIT 1`,
      ).get() as CycleRow | undefined;
      return row ? toCycle(row) : null;
    },

    /**
     * Atomically starts a new cycle and advances `next_run_at` when provided,
     * preventing duplicate/stacked cycles across rapid wake or timer events.
     */
    startCycle(input: {
      id?: string;
      trigger: DailyRunTrigger;
      startedAtMs: number;
      nextRunAtMs?: number | null;
    }): DailyRunCycle {
      return store.transaction(() => {
        ensureSingletonRow();
        const current = readScheduleRow();
        if (current?.active_cycle_id) {
          const existing = getCycle(current.active_cycle_id);
          if (
            existing &&
            (existing.status === "running" || existing.status === "paused")
          ) {
            return existing;
          }
        }
        const id = input.id ?? `daily_${randomUUID()}`;
        const trigger = DailyRunTriggerSchema.parse(input.trigger);
        sql(
          `INSERT INTO daily_run_cycles (
             id, trigger, status, phase, started_at,
             found_count, shortlisted_count, applied_count, sent_count,
             needs_you_count, skipped_blocked_employers_count, skipped_cap_count
           ) VALUES (?, ?, 'running', 'searching', ?, 0, 0, 0, 0, 0, 0, 0)`,
        ).run(id, trigger, input.startedAtMs);
        sql(
          `UPDATE daily_run_schedule
           SET active_cycle_id = ?,
               next_run_at = CASE WHEN ? THEN ? ELSE next_run_at END,
               updated_at = ?
           WHERE id = 1`,
        ).run(
          id,
          input.nextRunAtMs !== undefined ? 1 : 0,
          input.nextRunAtMs ?? null,
          input.startedAtMs,
        );
        return getCycle(id)!;
      });
    },

    updateCycle(
      id: string,
      patch: UpdateDailyRunCyclePatch,
    ): DailyRunCycle | null {
      return store.transaction(() => {
        const existing = sql("SELECT * FROM daily_run_cycles WHERE id = ?").get(
          id,
        ) as CycleRow | undefined;
        if (!existing) return null;
        if (patch.phase === "stopping") {
          // Persist Stop before awaiting cancellation, even if the app exits.
          sql(
            `UPDATE applications SET daily_run_owned = 0
             WHERE job_id IN (SELECT job_id FROM daily_run_shortlist WHERE cycle_id = ?)`,
          ).run(id);
          sql("DELETE FROM daily_run_shortlist WHERE cycle_id = ?").run(id);
        }
        const status =
          patch.status !== undefined
            ? DailyRunCycleStatusSchema.parse(patch.status)
            : existing.status;
        const phase =
          patch.phase !== undefined
            ? DailyRunPhaseSchema.parse(patch.phase)
            : existing.phase;
        sql(
          `UPDATE daily_run_cycles
           SET status = ?, phase = ?, finished_at = ?, search_id = ?,
               found_count = ?, shortlisted_count = ?, applied_count = ?,
               sent_count = ?, needs_you_count = ?,
               skipped_blocked_employers_count = ?, skipped_cap_count = ?,
               error = ?
           WHERE id = ?`,
        ).run(
          status,
          phase,
          patch.finishedAtMs !== undefined
            ? patch.finishedAtMs
            : existing.finished_at,
          patch.searchId !== undefined ? patch.searchId : existing.search_id,
          patch.foundCount ?? existing.found_count,
          patch.shortlistedCount ?? existing.shortlisted_count,
          patch.appliedCount ?? existing.applied_count,
          patch.sentCount ?? existing.sent_count,
          patch.needsYouCount ?? existing.needs_you_count,
          patch.skippedBlockedEmployersCount ??
            existing.skipped_blocked_employers_count,
          patch.skippedCapCount ?? existing.skipped_cap_count,
          patch.error !== undefined ? patch.error : existing.error,
          id,
        );
        return getCycle(id);
      });
    },

    finishCycle(
      id: string,
      input: {
        status: "completed" | "stopped" | "failed";
        finishedAtMs: number;
        error?: string | null;
      },
    ): DailyRunCycle | null {
      return store.transaction(() => {
        const existing = sql("SELECT * FROM daily_run_cycles WHERE id = ?").get(
          id,
        ) as CycleRow | undefined;
        if (!existing) return null;
        preparation.record(id);
        sql(
          `UPDATE daily_run_cycles
           SET status = ?, phase = 'idle', finished_at = ?, error = ?
           WHERE id = ?`,
        ).run(
          input.status,
          input.finishedAtMs,
          input.error !== undefined ? input.error : existing.error,
          id,
        );
        sql(
          `UPDATE daily_run_schedule
           SET active_cycle_id = CASE WHEN active_cycle_id = ? THEN NULL ELSE active_cycle_id END,
               last_run_at = ?,
               updated_at = ?
           WHERE id = 1`,
        ).run(id, input.finishedAtMs, input.finishedAtMs);
        return getCycle(id);
      });
    },

    /**
     * Marks cycles left `running` or `paused` by a prior process as `stopped`
     * without touching or re-queueing any applications or uncertain sends.
     */
    recoverInterruptedCycles(nowMs = Date.now()): number {
      return store.transaction(() => {
        ensureSingletonRow();
        for (const row of sql(
          "SELECT id FROM daily_run_cycles WHERE status IN ('running', 'paused')",
        ).all())
          preparation.record(String(row.id));
        const result = sql(
          `UPDATE daily_run_cycles
           SET status = 'stopped',
               phase = 'idle',
               finished_at = COALESCE(finished_at, ?),
               error = COALESCE(error, 'Interrupted when Nestor closed.')
           WHERE status IN ('running', 'paused')`,
        ).run(nowMs);
        sql(
          `UPDATE daily_run_schedule
           SET active_cycle_id = NULL, updated_at = ?
           WHERE id = 1 AND active_cycle_id IS NOT NULL`,
        ).run(nowMs);
        return Number(result.changes);
      });
    },
  };
}
