import {
  DEFAULT_DAILY_RUN_POSTED_WITHIN,
  DEFAULT_DAILY_RUN_TIME_LOCAL,
  DailyRunCadenceSchema,
  DailyRunCycleSchema,
  DailyRunCycleStatusSchema,
  DailyRunPhaseSchema,
  DailyRunPostedWithinSchema,
  DailyRunScheduleSchema,
  DailyRunTimeLocalSchema,
  DailyRunTriggerSchema,
  type DailyRunCadence,
  type DailyRunCycle,
  type DailyRunCycleStatus,
  type DailyRunPhase,
  type DailyRunPostedWithin,
  type DailyRunSchedule,
  type DailyRunTimeLocal,
  type DailyRunTrigger,
} from "@nestor/contracts";
import { randomUUID } from "node:crypto";

import type { JobStore } from "./job-store";
import { toIso } from "./job-list";
import { effectiveLedgerOutcomes } from "./sent-postings";

export const DAILY_RUN_SCHEMA = `
CREATE TABLE IF NOT EXISTS daily_run_schedule (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  cadence TEXT NOT NULL DEFAULT 'daily' CHECK (cadence IN ('daily')),
  time_local TEXT NOT NULL DEFAULT '09:00',
  daily_send_cap INTEGER,
  min_fit INTEGER,
  posted_within TEXT NOT NULL DEFAULT 'month' CHECK (posted_within IN ('week', 'month', 'any')),
  next_run_at INTEGER,
  last_run_at INTEGER,
  active_cycle_id TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO daily_run_schedule (id, enabled, cadence, time_local, updated_at)
  VALUES (1, 0, 'daily', '09:00', 0);

CREATE TABLE IF NOT EXISTS daily_run_cycles (
  id TEXT PRIMARY KEY,
  trigger TEXT NOT NULL CHECK (trigger IN ('scheduled', 'catch_up', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'stopped', 'failed')),
  phase TEXT NOT NULL CHECK (phase IN ('idle', 'searching', 'shortlisting', 'writing_resumes', 'applying', 'paused', 'stopping')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  search_id TEXT,
  found_count INTEGER NOT NULL DEFAULT 0,
  shortlisted_count INTEGER NOT NULL DEFAULT 0,
  applied_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  needs_you_count INTEGER NOT NULL DEFAULT 0,
  skipped_blocked_employers_count INTEGER NOT NULL DEFAULT 0,
  skipped_cap_count INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS daily_run_cycles_by_start ON daily_run_cycles (started_at DESC);
`;

type ScheduleRow = {
  enabled: number;
  cadence: DailyRunCadence;
  time_local: DailyRunTimeLocal;
  daily_send_cap: number | null;
  min_fit: number | null;
  posted_within: string | null;
  next_run_at: number | null;
  last_run_at: number | null;
  active_cycle_id: string | null;
};

type CycleRow = {
  id: string;
  trigger: DailyRunTrigger;
  status: DailyRunCycleStatus;
  phase: DailyRunPhase;
  started_at: number;
  finished_at: number | null;
  search_id: string | null;
  found_count: number;
  shortlisted_count: number;
  applied_count: number;
  sent_count: number;
  needs_you_count: number;
  skipped_blocked_employers_count: number;
  skipped_cap_count: number;
  error: string | null;
};

function toSchedule(row: ScheduleRow | undefined): DailyRunSchedule {
  if (!row) {
    return DailyRunScheduleSchema.parse({});
  }
  const parsedPostedWithin = DailyRunPostedWithinSchema.safeParse(
    row.posted_within,
  );
  return DailyRunScheduleSchema.parse({
    enabled: row.enabled === 1,
    cadence: DailyRunCadenceSchema.parse(row.cadence),
    timeLocal: DailyRunTimeLocalSchema.parse(
      row.time_local || DEFAULT_DAILY_RUN_TIME_LOCAL,
    ),
    dailySendCap: row.daily_send_cap ?? null,
    minFit: row.min_fit ?? null,
    postedWithin: parsedPostedWithin.success
      ? parsedPostedWithin.data
      : DEFAULT_DAILY_RUN_POSTED_WITHIN,
    nextRunAt: row.next_run_at === null ? null : toIso(row.next_run_at),
    lastRunAt: row.last_run_at === null ? null : toIso(row.last_run_at),
    activeCycleId: row.active_cycle_id ?? null,
  });
}

function toCycle(row: CycleRow): DailyRunCycle {
  return DailyRunCycleSchema.parse({
    id: row.id,
    trigger: DailyRunTriggerSchema.parse(row.trigger),
    status: DailyRunCycleStatusSchema.parse(row.status),
    phase: DailyRunPhaseSchema.parse(row.phase),
    startedAt: toIso(row.started_at),
    finishedAt: row.finished_at === null ? null : toIso(row.finished_at),
    searchId: row.search_id,
    foundCount: row.found_count,
    shortlistedCount: row.shortlisted_count,
    appliedCount: row.applied_count,
    sentCount: row.sent_count,
    needsYouCount: row.needs_you_count,
    skippedBlockedEmployersCount: row.skipped_blocked_employers_count,
    skippedCapCount: row.skipped_cap_count,
    error: row.error,
  });
}

export interface SaveDailyRunSchedulePatch {
  enabled?: boolean;
  cadence?: DailyRunCadence;
  timeLocal?: DailyRunTimeLocal;
  dailySendCap?: number | null;
  minFit?: number | null;
  postedWithin?: DailyRunPostedWithin;
  nextRunAtMs?: number | null;
  lastRunAtMs?: number | null;
  activeCycleId?: string | null;
}

export interface UpdateDailyRunCyclePatch {
  status?: DailyRunCycleStatus;
  phase?: DailyRunPhase;
  finishedAtMs?: number | null;
  searchId?: string | null;
  foundCount?: number;
  shortlistedCount?: number;
  appliedCount?: number;
  sentCount?: number;
  needsYouCount?: number;
  skippedBlockedEmployersCount?: number;
  skippedCapCount?: number;
  error?: string | null;
}

export type DailyRunStore = ReturnType<typeof createDailyRunStore>;

/** Persisted SQLite schedule and cycle records for the in-app Daily run scheduler. */
export function createDailyRunStore(store: JobStore) {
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

  const getCycle = (id: string): DailyRunCycle | null => {
    const row = sql("SELECT * FROM daily_run_cycles WHERE id = ?").get(id) as
      | CycleRow
      | undefined;
    return row ? toCycle(row) : null;
  };

  return {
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

    /** Confirmed sends recorded since the given local-day start (ADR 0079 #6). */
    countConfirmedSendsSince(startOfLocalDayMs: number): number {
      const row = sql(
        `SELECT COUNT(*) AS n FROM applications
         WHERE state = 'submitted' AND submitted_at IS NOT NULL AND submitted_at >= ?`,
      ).get(startOfLocalDayMs) as { n: number };
      return row.n;
    },

    /** Autonomous sends currently queued, running, or submitting (for dailySendCap headroom). */
    countInFlightAutonomousSends(): number {
      const row = sql(
        `SELECT COUNT(*) AS n FROM applications
         WHERE mode = 'autonomous_submit'
           AND state IN ('queued', 'running', 'submitting')`,
      ).get() as { n: number };
      return row.n;
    },

    /**
     * Returns true when this job has an unsettled `outcome_uncertain` send
     * in either `applications` or the durable send ledger (`send_outcomes`/`send_keys`).
     * Hard invariant: never auto-requeue or replay uncertain sends.
     */
    hasUnsettledUncertainSend(jobId: number): boolean {
      const appUncertain = sql(
        `SELECT 1 FROM applications
         WHERE job_id = ?
           AND (
             state = 'uncertain'
             OR (
               submitted_at IS NULL
               AND submission_outcome_json IS NOT NULL
               AND json_valid(submission_outcome_json)
               AND json_extract(submission_outcome_json, '$.outcome') = 'outcome_uncertain'
             )
           )
         LIMIT 1`,
      ).get(jobId);
      if (appUncertain) return true;
      const outcomes = effectiveLedgerOutcomes(store.sql).filter(
        (entry) => entry.jobId === String(jobId),
      );
      return outcomes.some((entry) => entry.outcome === "outcome_uncertain");
    },

    /**
     * Matching eligible `found` jobs seen or added by this cycle's search,
     * respecting the fit model's own score and eligibility verdict (no code vetoes).
     */
    findEligibleFoundJobsForCycle(input: {
      searchId: string | null;
      sinceMs: number;
      minFit: number | null;
    }): number[] {
      const rows = sql(
        `SELECT j.id, d.fit_json
         FROM jobs j
         LEFT JOIN job_details d ON d.job_id = j.id
         WHERE j.stage = 'found'
           AND (
             (? IS NOT NULL AND j.found_by = ?)
             OR j.seen_at >= ?
           )
           AND (? IS NULL OR j.fit_score >= ?)
           AND j.fit_score >= 0
           AND NOT EXISTS (
             SELECT 1 FROM applications a WHERE a.job_id = j.id
           )
         ORDER BY j.fit_score DESC, j.found_at DESC, j.id DESC`,
      ).all(
        input.searchId,
        input.searchId,
        input.sinceMs,
        input.minFit,
        input.minFit,
      ) as Array<{ id: number; fit_json: string | null }>;

      const eligible: number[] = [];
      for (const row of rows) {
        if (row.fit_json) {
          try {
            const parsed = JSON.parse(row.fit_json) as {
              limit?: { kind?: string };
            };
            if (parsed.limit?.kind === "eligibility") continue;
          } catch {
            // Keep when fit_json is unreadable; score already passed.
          }
        }
        if (this.hasUnsettledUncertainSend(row.id)) continue;
        eligible.push(row.id);
      }
      return eligible;
    },
  };
}
