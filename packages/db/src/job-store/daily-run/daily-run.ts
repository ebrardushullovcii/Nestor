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
  NESTOR_REQUEST_REJECTED_MESSAGE,
  NO_DAILY_RUN_HELD_SLOTS,
  normalizeEmployerKey,
  type ApplyJobSkip,
  type DailyRunCadence,
  type DailyRunCycle,
  type DailyRunHeldSlots,
  type DailyRunReport,
  type DailyRunCycleStatus,
  type DailyRunPhase,
  type DailyRunPostedWithin,
  type DailyRunSchedule,
  type DailyRunTimeLocal,
  type DailyRunTrigger,
} from "@nestor/contracts";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { createDailyPreparation } from "./daily-run-preparation";

import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { FIT_LOCKED_JOB, READY_FOR_FIT } from "../fit/fit-rules";
import { readResumePostingResult } from "../resumes/resume-row";
import {
  effectiveLedgerOutcomes,
  parseCanonicalJobId,
} from "../sends/effective-ledger-outcomes";
import {
  findMatchingSiteQuotaCooldown,
  normalizeHttpOrigin,
  readActiveSiteQuotaCooldowns,
} from "../sends/site-quota-rules";
import { readEmployerPacingUsageMap } from "../sends/employer-pacing-rules";

const HELD_RANK: Record<keyof DailyRunHeldSlots, number> = {
  uncertain: 3,
  sending: 2,
  review: 1,
  filling: 0,
};

// Capture ownership in the same transaction as the queue write. The shortlist
// is transient and a job can subsequently be picked up by a different run.
const recordDailyApplication = `
  INSERT OR IGNORE INTO daily_run_applications(cycle_id, application_id)
  SELECT cycle_id, NEW.id FROM daily_run_shortlist
  WHERE job_id = NEW.job_id AND cycle_id IS NOT NULL
    AND NEW.daily_run_owned = 1 AND NEW.state = 'queued';
  DELETE FROM daily_run_preparations
  WHERE job_id = NEW.job_id AND cycle_id = (
    SELECT cycle_id FROM daily_run_shortlist WHERE job_id = NEW.job_id
  ) AND NEW.daily_run_owned = 1 AND NEW.state = 'queued';
  DELETE FROM daily_run_shortlist WHERE job_id = NEW.job_id;
`;

const DAILY_RUN_CYCLES_TABLE = `CREATE TABLE IF NOT EXISTS daily_run_cycles (
  id TEXT PRIMARY KEY,
  trigger TEXT NOT NULL CHECK (trigger IN ('scheduled', 'catch_up', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'stopped', 'failed')),
  phase TEXT NOT NULL CHECK (phase IN ('idle', 'searching', 'scoring', 'shortlisting', 'writing_resumes', 'applying', 'paused', 'stopping')),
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
);`;

/**
 * Widens the persisted `daily_run_cycles.phase` CHECK constraint on existing
 * databases to allow `'scoring'`, preserving every existing cycle and child row
 * in `daily_run_applications`, `daily_run_preparations`, and `daily_run_shortlist`.
 */
function migrateDailyRunCyclePhases(db: DatabaseSync): void {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='table' AND name='daily_run_cycles'",
    )
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'scoring'")) return;
  const columns = `id, trigger, status, phase, started_at, finished_at, search_id,
    found_count, shortlisted_count, applied_count, sent_count, needs_you_count,
    skipped_blocked_employers_count, skipped_cap_count, error`;
  const manageTransaction = !db.isTransaction;
  const fkRow = manageTransaction
    ? (db.prepare("PRAGMA foreign_keys").get() as
        | { foreign_keys?: number }
        | undefined)
    : undefined;
  const restoreForeignKeys = fkRow?.foreign_keys === 1;
  if (manageTransaction) {
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("BEGIN IMMEDIATE");
  }
  try {
    db.exec(`
      ${DAILY_RUN_CYCLES_TABLE.replace("IF NOT EXISTS daily_run_cycles", "daily_run_cycles_expanded")}
      INSERT INTO daily_run_cycles_expanded (${columns}) SELECT ${columns} FROM daily_run_cycles;
      PRAGMA legacy_alter_table = ON;
      DROP TABLE daily_run_cycles;
      ALTER TABLE daily_run_cycles_expanded RENAME TO daily_run_cycles;
      PRAGMA legacy_alter_table = OFF;
      CREATE INDEX IF NOT EXISTS daily_run_cycles_by_start ON daily_run_cycles (started_at DESC);
    `);
    if (manageTransaction) {
      db.exec("COMMIT");
    }
  } catch (error) {
    if (manageTransaction && db.isTransaction) {
      db.exec("ROLLBACK");
    }
    throw error;
  } finally {
    if (manageTransaction && restoreForeignKeys) {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }
}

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

${DAILY_RUN_CYCLES_TABLE}
CREATE INDEX IF NOT EXISTS daily_run_cycles_by_start ON daily_run_cycles (started_at DESC);
CREATE TABLE IF NOT EXISTS daily_run_applications (
  cycle_id TEXT NOT NULL REFERENCES daily_run_cycles(id) ON DELETE CASCADE,
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  PRIMARY KEY(cycle_id, application_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS daily_run_applications_by_application ON daily_run_applications (application_id);

-- Preserve the reason a shortlisted job never reached this run's queue.
CREATE TABLE IF NOT EXISTS daily_run_preparations (
  cycle_id TEXT NOT NULL REFERENCES daily_run_cycles(id) ON DELETE CASCADE,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  reason TEXT,
  detail TEXT,
  PRIMARY KEY(cycle_id, job_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS daily_preparation_by_job ON daily_run_preparations (job_id);

-- Ownership lasts until Apply takes the job or the person takes it back.
-- A return to Found must not immediately re-enter Daily as a fresh discovery.
CREATE TABLE IF NOT EXISTS daily_run_shortlist (
  job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  cycle_id TEXT REFERENCES daily_run_cycles(id) ON DELETE CASCADE
);
DROP TRIGGER IF EXISTS daily_run_job_moved;
CREATE TRIGGER daily_run_job_moved AFTER UPDATE OF stage ON jobs
WHEN NEW.stage <> OLD.stage
BEGIN
  UPDATE daily_run_shortlist SET cycle_id = NULL WHERE job_id = NEW.id AND NEW.stage = 'found';
  DELETE FROM daily_run_shortlist WHERE job_id = NEW.id AND NEW.stage <> 'found';
  UPDATE applications SET daily_run_owned = 0 WHERE job_id = NEW.id AND daily_run_owned = 1;
END;
DROP TRIGGER IF EXISTS daily_run_job_queued;
CREATE TRIGGER daily_run_job_queued AFTER INSERT ON applications
BEGIN ${recordDailyApplication} END;
DROP TRIGGER IF EXISTS daily_run_job_requeued;
CREATE TRIGGER daily_run_job_requeued AFTER UPDATE OF state ON applications
WHEN NEW.state <> OLD.state
BEGIN ${recordDailyApplication} END;
DROP TRIGGER IF EXISTS daily_run_draft_edited;
CREATE TRIGGER daily_run_draft_edited AFTER INSERT ON resume_changes
BEGIN
  DELETE FROM daily_run_shortlist WHERE job_id = NEW.job_id;
  UPDATE applications SET daily_run_owned = 0 WHERE job_id = NEW.job_id AND daily_run_owned = 1;
END;
`;

// Untouched Daily work paused before attempting solely because of a temporary site quota cooldown.
const DAILY_QUOTA_PAUSED_APPLICATION = `EXISTS (
  SELECT 1 FROM applications a
  WHERE a.job_id = j.id
    AND a.daily_run_owned = 1
    AND a.site_quota_paused = 1
    AND a.state = 'stopped'
    AND a.attempt = 0
    AND a.submitted_at IS NULL
    AND a.submission_outcome_json IS NULL
    AND a.disposition IS NULL
    AND a.posting_closed = 0
    AND a.person_send = 0
    AND a.review_refill = 0
    AND a.send_request IS NULL
    AND NOT EXISTS (SELECT 1 FROM application_details d WHERE d.application_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM application_attempt_progress p WHERE p.application_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.application_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM application_resume_archive r WHERE r.application_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM application_origins o WHERE o.application_id = a.id)
) AND NOT EXISTS (
  SELECT 1 FROM tracker t
  WHERE t.job_id = j.id
    AND (
      t.archived_at IS NOT NULL
      OR t.applied_at IS NOT NULL
      OR t.status NOT IN ('applying', 'not_sent')
    )
)`;

// NULL ownership records a withdrawal. A manual shortlist has no owner row.
const DAILY_INTAKE = `(
  (
    ((j.stage = 'found' AND own.job_id IS NULL)
      OR (j.stage = 'shortlisted' AND own.cycle_id IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)
  )
  OR (
    j.stage = 'shortlisted'
    AND (own.job_id IS NULL OR own.cycle_id IS NOT NULL)
    AND ${DAILY_QUOTA_PAUSED_APPLICATION}
  )
)`;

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

interface SaveDailyRunSchedulePatch {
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

interface UpdateDailyRunCyclePatch {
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

export interface DailyRunEligibleJobCandidate {
  id: number;
  company: string;
  url: string;
  applyUrl: string | null;
  /** Picked solely for a new assessment. No qualifying score to report yet. */
  refreshOnly?: true;
}

interface DailyRunEligibleFoundJobsInput {
  /** Re-read only this wave's still-owned jobs before handing them to Apply. */
  wave?: { cycleId: string; ids: readonly number[] };
  /** Reconsider deferred sightings from this search even if the earlier fit
   * would not have put them in the ordinary backlog. */
  searchId?: string | null;
  /** Legacy parameter. Backlog intake is independent of discovery time. */
  sinceMs?: number;
  minFit: number | null;
  /**
   * When set, excludes dated postings (`posted_at > 0`) older than this cutoff
   * unless `isActiveOpeningsJob` identifies the listing/source as an
   * active-openings employer catalog (`listsOnlyActiveOpenings`). Undated
   * postings (`posted_at = 0`) stay eligible.
   */
  postedAfterMs?: number | null;
  isActiveOpeningsJob?: (job: {
    url: string;
    applyUrl: string | null;
    sightingUrls: readonly string[];
    sourceUrls: readonly string[];
  }) => boolean;
}

export type DailyRunPreGateDecision =
  | "allow"
  | "not_found_or_applied"
  | "uncertain"
  | "site_quota_cooldown"
  | "employer_reserved"
  | "employer_pacing_limit";

export type DailyRunStore = ReturnType<typeof createDailyRunStore>;

/** Persisted SQLite schedule and cycle records for the in-app Daily run scheduler. */
export function createDailyRunStore(store: JobStore) {
  migrateDailyRunCyclePhases(store.db);
  const { sql } = store;
  const preparation = createDailyPreparation(store);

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

  const hasAppUncertainSend = (jobId: number): boolean =>
    Boolean(
      sql(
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
      ).get(jobId),
    );

  // State broadcasts and both wave checks share the same effective receipts.
  // The posting index tracks ledger writes, rollbacks and other connections.
  let ledger:
    | {
        version: string;
        unsettled: Set<string>;
        sentOrUnsettled: Set<string>;
        confirmedAt: Map<number, number>;
        /** When each unsettled send was attempted or armed. */
        unsettledAt: Map<number, number>;
        /** Jobs whose effective receipt is uncertain, not only armed. */
        uncertainIds: Set<number>;
      }
    | undefined;
  const readLedger = () => {
    const { version } = sql(
      `SELECT revision || ':' || data_version AS version
       FROM temp.sent_posting_revision, pragma_data_version`,
    ).get() as { version: string };
    if (ledger?.version === version) return ledger;
    const unsettled = new Set<string>();
    const sentOrUnsettled = new Set<string>();
    const confirmedAt = new Map<number, number>();
    const unsettledAt = new Map<number, number>();
    const uncertainIds = new Set<number>();
    const noteUnsettled = (jobId: string, iso: unknown) => {
      unsettled.add(jobId);
      const id = parseCanonicalJobId(jobId);
      const at = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
      if (id !== null && Number.isFinite(at))
        unsettledAt.set(id, Math.max(at, unsettledAt.get(id) ?? -Infinity));
      return id;
    };
    for (const entry of effectiveLedgerOutcomes(store.sql)) {
      if (entry.outcome === "outcome_uncertain") {
        const receipt = JSON.parse(entry.value) as { attemptedAt?: unknown };
        const id = noteUnsettled(entry.jobId, receipt.attemptedAt);
        if (id !== null) uncertainIds.add(id);
      }
      if (entry.outcome !== "submitted") continue;
      // An undated legacy receipt still excludes this posting from intake.
      sentOrUnsettled.add(entry.jobId);
      const id = parseCanonicalJobId(entry.jobId);
      if (id === null) continue;
      const receipt = JSON.parse(entry.value) as {
        verifiedAt?: string | null;
        attemptedAt?: string;
      };
      const at =
        entry.confirmedAtMs ??
        Date.parse(receipt.verifiedAt ?? receipt.attemptedAt ?? "");
      if (at > (confirmedAt.get(id) ?? -Infinity)) confirmedAt.set(id, at);
    }
    for (const row of sql(
      `SELECT json_extract(value, '$.jobId') AS jobId,
              COALESCE(json_extract(value, '$.armedAt'), json_extract(value, '$.createdAt')) AS at
       FROM send_keys
       WHERE json_valid(value) AND json_extract(value, '$.status') = 'armed'`,
    ).all() as { jobId: string; at: unknown }[]) {
      noteUnsettled(row.jobId, row.at);
    }
    for (const id of unsettled) sentOrUnsettled.add(id);
    ledger = {
      version,
      unsettled,
      sentOrUnsettled,
      confirmedAt,
      unsettledAt,
      uncertainIds,
    };
    return ledger;
  };

  // A confirmed receipt may precede its application projection. Count each
  // job once, including while that projection still says it is in flight.
  // Sends count on the day they were made, not the day they were confirmed.
  // A send in progress, or one attempted today whose outcome is still
  // uncertain, may already have reached the employer, so it holds a slot.
  // A fill-only form any Daily run started today is filling or waiting for
  // the person, so it holds a slot across runs and restarts. Manual forms and
  // forms from an earlier day's run hold none until they are actually sent.
  // Each held job is reported once, under its most send-like kind.
  const classifySendUsage = (
    dayStart: number,
    includePrepared: readonly number[] = [],
  ) => {
    const { confirmedAt, unsettledAt, uncertainIds } = readLedger();
    const confirmed = new Set<number>();
    for (const [id, at] of confirmedAt) {
      if (at >= dayStart) confirmed.add(id);
    }
    const inFlight = new Map<number, keyof DailyRunHeldSlots>();
    const hold = (id: number, kind: keyof DailyRunHeldSlots) => {
      const prev = inFlight.get(id);
      if (prev === undefined || HELD_RANK[kind] > HELD_RANK[prev])
        inFlight.set(id, kind);
    };
    for (const [id, at] of unsettledAt) {
      if (at >= dayStart)
        hold(id, uncertainIds.has(id) ? "uncertain" : "sending");
    }
    // The application projection can show an uncertain send before or
    // without its ledger receipt.
    for (const row of sql(
      `SELECT job_id, json_extract(submission_outcome_json, '$.attemptedAt') AS at
       FROM applications
       WHERE submitted_at IS NULL
         AND submission_outcome_json IS NOT NULL AND json_valid(submission_outcome_json)
         AND json_extract(submission_outcome_json, '$.outcome') = 'outcome_uncertain'`,
    ).all() as { job_id: number; at: unknown }[]) {
      if (typeof row.at === "string" && Date.parse(row.at) >= dayStart)
        hold(row.job_id, "uncertain");
    }
    for (const row of sql(
      `SELECT a.job_id, a.state FROM applications a
       WHERE (a.state = 'submitted' AND a.submitted_at >= ?)
          OR a.state = 'submitting'
          OR (a.mode = 'autonomous_submit' AND a.state IN ('queued', 'running'))
          OR (a.state = 'ready' AND a.job_id IN (SELECT value FROM json_each(?)))
          OR (a.mode <> 'autonomous_submit'
              AND a.state IN ('queued', 'running', 'ready')
              AND a.posting_closed = 0 AND a.disposition IS NULL
              AND EXISTS (
                SELECT 1 FROM daily_run_applications d
                JOIN daily_run_cycles c ON c.id = d.cycle_id
                WHERE d.application_id = a.id AND c.started_at >= ?))`,
    ).all(dayStart, JSON.stringify(includePrepared), dayStart) as {
      job_id: number;
      state: string;
    }[]) {
      if (row.state === "submitted") confirmed.add(row.job_id);
      else
        hold(
          row.job_id,
          row.state === "submitting"
            ? "sending"
            : row.state === "ready"
              ? "review"
              : "filling",
        );
    }
    for (const id of confirmed) inFlight.delete(id);
    return { confirmed, inFlight };
  };
  const sendUsageSince = (
    dayStart: number,
    includePrepared: readonly number[] = [],
  ) => {
    const { confirmed, inFlight } = classifySendUsage(
      dayStart,
      includePrepared,
    );
    return { confirmed: confirmed.size, inFlight: inFlight.size };
  };
  /** The same usage as sendUsageSince, with held slots broken down by kind. */
  const dailySendUsage = (
    dayStart: number,
    includePrepared: readonly number[] = [],
  ): { sent: number; held: DailyRunHeldSlots } => {
    const { confirmed, inFlight } = classifySendUsage(
      dayStart,
      includePrepared,
    );
    const held = { ...NO_DAILY_RUN_HELD_SLOTS };
    for (const kind of inFlight.values()) held[kind] += 1;
    return { sent: confirmed.size, held };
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
    readReport({
      cycleId,
      state: filter,
      offset = 0,
      preparationOffset = 0,
      limit = 25,
    }: {
      cycleId?: string | undefined;
      state?: keyof DailyRunReport["current"] | undefined;
      offset?: number;
      preparationOffset?: number | undefined;
      limit?: number;
    } = {}): DailyRunReport | null {
      const cycle = sql(
        `SELECT *, rowid AS sequence FROM daily_run_cycles
         ${cycleId === undefined ? "" : "WHERE id = ?"}
         ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      ).get(...(cycleId === undefined ? [] : [cycleId])) as
        | (CycleRow & { sequence: number })
        | undefined;
      if (!cycle) return null;
      const adjacent = (older: boolean) => {
        const order = older ? "DESC" : "ASC";
        const neighbor = sql(
          `SELECT id FROM daily_run_cycles
           WHERE (started_at, rowid) ${older ? "<" : ">"} (?, ?)
           ORDER BY started_at ${order}, rowid ${order} LIMIT 1`,
        ).get(cycle.started_at, cycle.sequence);
        return neighbor ? String(neighbor.id) : null;
      };
      // Empty sets yield NULL. Only label a form parked if it has an
      // outstanding step and the person parked every outstanding step.
      const state = `CASE WHEN a.posting_closed = 1 THEN 'closed'
                     WHEN a.state='needs_you' AND (a.disposition IS NULL OR a.disposition='blocked')
                       AND (SELECT MIN(t.parked_at IS NOT NULL)
                            FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id
                            WHERE n.application_id=a.id AND t.resolved_at IS NULL)
                       THEN 'parked'
                     ELSE COALESCE(a.disposition, a.state) END`;
      const linked = `FROM daily_run_applications d
                      JOIN applications a ON a.id = d.application_id
                      JOIN jobs j ON j.id = a.job_id WHERE d.cycle_id = ?`;
      const current: DailyRunReport["current"] = {};
      let total = 0;
      let sentAfterRun = 0;
      for (const row of sql(
        `SELECT ${state} AS outcome, COUNT(*) AS n,
                COUNT(*) FILTER (WHERE a.submitted_at > ?) AS sentLater
         ${linked} GROUP BY outcome`,
      ).all(cycle.finished_at, cycle.id) as {
        outcome: keyof typeof current;
        n: number;
        sentLater: number;
      }[]) {
        total += row.n;
        current[row.outcome] = row.n;
        if (row.outcome === "submitted") sentAfterRun = row.sentLater;
      }
      // A send made during the run can be confirmed only after it, for
      // example an uncertain send the person settled later. It keeps its send
      // time, so it is neither in sentAfterRun nor in the recorded sentCount.
      // The earliest ledger confirmation wins over a later re-check.
      let confirmedAfterRun = 0;
      if (cycle.finished_at !== null && current.submitted) {
        for (const row of sql(
          `SELECT a.submission_outcome_json AS receipt,
             (SELECT json_group_array(COALESCE(json_extract(so.value, '$.verifiedAt'),
                                               json_extract(so.value, '$.attemptedAt')))
              FROM send_outcomes so
              WHERE so.job_id = CAST(a.job_id AS TEXT) AND json_valid(so.value)
                AND json_extract(so.value, '$.outcome') = 'submitted') AS confirmations
           ${linked} AND ${state} = 'submitted' AND a.submitted_at <= ?`,
        ).all(cycle.id, cycle.finished_at) as {
          receipt: string | null;
          /** JSON array of every submitted receipt time for the job. */
          confirmations: string | null;
        }[]) {
          const times = (JSON.parse(row.confirmations ?? "[]") as unknown[])
            .map((at) => (typeof at === "string" ? Date.parse(at) : Number.NaN))
            .filter(Number.isFinite);
          let confirmed = times.length ? Math.min(...times) : Number.NaN;
          if (!times.length && row.receipt) {
            try {
              const receipt = JSON.parse(row.receipt) as {
                verifiedAt?: unknown;
                attemptedAt?: unknown;
              };
              const at = receipt.verifiedAt ?? receipt.attemptedAt;
              if (typeof at === "string") confirmed = Date.parse(at);
            } catch {
              // A malformed projection has no confirmation time to report.
            }
          }
          if (confirmed > cycle.finished_at) confirmedAfterRun++;
        }
      }
      // A shared question has a link per form, sometimes even per field.
      // Keep parked tasks separate and never count a receipt check as a question.
      const attention = sql(
        `SELECT COUNT(DISTINCT a.id) FILTER (WHERE t.parked_at IS NULL) AS applications,
           COUNT(DISTINCT t.id) FILTER (WHERE t.parked_at IS NULL AND t.kind='question' AND t.input<>'file') AS questions,
           COUNT(DISTINCT t.id) FILTER (WHERE t.parked_at IS NULL AND t.kind='question' AND t.input='file') AS files,
           COUNT(DISTINCT t.id) FILTER (WHERE t.parked_at IS NULL AND t.kind<>'question') AS browserSteps,
           COUNT(DISTINCT t.id) FILTER (WHERE t.parked_at IS NOT NULL) AS parked
         FROM daily_run_applications d
         JOIN applications a ON a.id=d.application_id
         JOIN application_needs_you n ON n.application_id=a.id
         JOIN needs_you t ON t.id=n.task_id
         WHERE d.cycle_id=? AND a.state='needs_you' AND a.posting_closed=0
           AND (a.disposition IS NULL OR a.disposition='blocked') AND t.resolved_at IS NULL`,
      ).get(cycle.id) as DailyRunReport["attention"];
      // Application identity stays stable while an answer or a receipt changes
      // its state. Paging by status would skip or repeat rows during recovery.
      const rows = sql(
        `SELECT a.id, a.job_id AS jobId, j.title, j.company, j.location,
          ${state} AS state, a.updated_at AS updatedAt, a.error ${linked}
         ${filter ? `AND ${state} = ?` : ""}
         ORDER BY d.application_id LIMIT ? OFFSET ?`,
      ).all(cycle.id, ...(filter ? [filter] : []), limit, offset) as Array<
        Omit<DailyRunReport["applications"][number], "updatedAt"> & {
          updatedAt: number;
        }
      >;
      return {
        cycle: toCycle(cycle),
        search:
          (sql(
            "SELECT added, merged, already_saved AS alreadySaved FROM searches WHERE id = ?",
          ).get(cycle.search_id) as DailyRunReport["search"] | undefined) ??
          null,
        preparation: preparation.report(
          cycle.id,
          cycle.shortlisted_count - Math.max(total, cycle.applied_count),
          preparationOffset,
          limit,
        ),
        previousCycleId: adjacent(true),
        nextCycleId: adjacent(false),
        current,
        sentAfterRun,
        confirmedAfterRun,
        attention,
        total,
        applications: rows.map((row) => ({
          ...row,
          updatedAt: toIso(row.updatedAt),
        })),
      };
    },

    ownsSearch(searchId: string): boolean {
      return !!sql(
        "SELECT 1 FROM daily_run_cycles WHERE search_id = ? LIMIT 1",
      ).get(searchId);
    },

    /** Pending fits can enter the ranking even when their previous score could not. */
    hasPendingFits(): boolean {
      return Boolean(
        sql(`SELECT 1 FROM jobs j
          JOIN job_details d ON d.job_id = j.id
          LEFT JOIN daily_run_shortlist own ON own.job_id = j.id
          WHERE j.stage = 'found' AND ${READY_FOR_FIT}
            AND j.hide_owner IS NOT 'closed_listing'
            AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%'
            AND ${DAILY_INTAKE}
          LIMIT 1`).get(),
      );
    },

    /** Move and record in one commit, before any resume worker gets notified. */
    shortlistWave(cycleId: string, ids: readonly number[]): number[] {
      return store.transaction(() => {
        const rows = sql(
          `SELECT j.id, j.stage FROM jobs j
           LEFT JOIN daily_run_shortlist own ON own.job_id = j.id
           WHERE j.id IN (SELECT value FROM json_each(?))
             AND ${DAILY_INTAKE}
             AND (j.stage = 'shortlisted' OR j.fit_stale = 0)`,
        ).all(JSON.stringify(ids)) as { id: number; stage: string }[];
        const fresh = rows.filter((r) => r.stage === "found").map((r) => r.id);
        if (fresh.length) {
          store.moveJobs({ selection: { ids: fresh }, to: "shortlisted" });
        }
        const owned = new Set(rows.map((r) => r.id));
        sql(
          `INSERT OR REPLACE INTO daily_run_shortlist(job_id, cycle_id)
           SELECT value, ? FROM json_each(?)`,
        ).run(cycleId, JSON.stringify([...owned]));
        sql(
          `INSERT OR IGNORE INTO daily_run_preparations(cycle_id, job_id)
           SELECT ?, value FROM json_each(?)`,
        ).run(cycleId, JSON.stringify([...owned]));
        sql(
          "UPDATE daily_run_cycles SET shortlisted_count = shortlisted_count + ? WHERE id = ?",
        ).run(owned.size, cycleId);
        return ids.filter((id) => owned.has(id));
      });
    },

    recordUnqueued(cycleId: string, skipped: readonly ApplyJobSkip[]) {
      if (skipped.length)
        store.transaction(() => preparation.record(cycleId, skipped));
    },

    deferWave(cycleId: string, ids: readonly number[]): void {
      store.transaction(() => {
        const deferred = sql(
          `DELETE FROM daily_run_shortlist WHERE cycle_id = ?
           AND job_id IN (SELECT value FROM json_each(?)) RETURNING job_id`,
        ).all(cycleId, JSON.stringify(ids)) as { job_id: number }[];
        if (deferred.length) {
          sql(
            `DELETE FROM daily_run_preparations WHERE cycle_id = ?
             AND job_id IN (SELECT value FROM json_each(?))`,
          ).run(cycleId, JSON.stringify(deferred.map((row) => row.job_id)));
          const toFound = sql(
            `SELECT j.id FROM jobs j
             WHERE j.id IN (SELECT value FROM json_each(?))
               AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)`,
          ).all(JSON.stringify(deferred.map((row) => row.job_id))) as {
            id: number;
          }[];
          if (toFound.length) {
            store.moveJobs({
              selection: { ids: toFound.map((row) => row.id) },
              to: "found",
            });
          }
        }
      });
    },

    fitContextFingerprint(): string | null {
      const row = sql("SELECT fingerprint FROM fit_context WHERE id=1").get();
      return typeof row?.fingerprint === "string" ? row.fingerprint : null;
    },

    waveResumeWork(cycleId: string, ids: readonly number[]) {
      const rows = sql(
        `SELECT d.job_id, r.state, r.error FROM daily_run_shortlist d
         LEFT JOIN resumes r ON r.job_id = d.job_id
         WHERE d.cycle_id = ? AND d.job_id IN (SELECT value FROM json_each(?))
           AND (r.job_id IS NULL OR r.state IN ('queued', 'writing'))`,
      ).all(cycleId, JSON.stringify(ids)) as {
        job_id: number;
        state: string | null;
        error: string | null;
      }[];
      const rejected = new Set<number>();
      for (const row of rows) {
        if (
          row.state === "queued" &&
          row.error === NESTOR_REQUEST_REJECTED_MESSAGE
        )
          rejected.add(row.job_id);
      }
      return { pending: rows.length - rejected.size, rejected };
    },

    /**
     * Promotes specific unlocked `found` jobs whose cached fit is factually
     * stale (e.g., expired posting deadline, scorer/timezone context upgrade,
     * or newly observed availability/feed evidence) into the immediate fit
     * queue without waking the unseen backlog.
     */
    requestStaleFits(ids: readonly number[]): number[] {
      if (!ids.length) return [];
      const promoted = store.transaction(() =>
        (
          sql(
            `UPDATE jobs AS j SET fit_stale = 1
             WHERE j.stage = 'found'
               AND j.fit_stale = 0
               AND NOT ${FIT_LOCKED_JOB}
               AND j.hide_owner IS NOT 'closed_listing'
               AND j.id IN (SELECT value FROM json_each(?))
             RETURNING id`,
          ).all(JSON.stringify(ids)) as { id: number }[]
        ).map((row) => row.id),
      );
      if (promoted.length) {
        store.notify({
          cause: "fit",
          stages: ["found"],
          ids: promoted,
          searchId: null,
        });
      }
      return promoted;
    },

    /**
     * Retires owned wave jobs whose pre-writer verification already failed
     * with a non-recoverable posting verdict (closed, place, not_a_listing,
     * person_exclusion, mismatch). Records their outcome in
     * `daily_run_preparations` and clears Daily ownership (`cycle_id = NULL`)
     * so they neither consume remaining wave cap slots nor get re-picked on
     * subsequent Daily cycles while keeping the failed job visible for explicit
     * human review or Rewrite.
     */
    retireFailedWavePreparations(
      cycleId: string,
      ids: readonly number[],
    ): number[] {
      if (!ids.length) return [];
      return store.transaction(() => {
        const rows = sql(
          `SELECT d.job_id, r.posting_result_json, r.error
           FROM daily_run_shortlist d
           JOIN resumes r ON r.job_id = d.job_id
           WHERE d.cycle_id = ?
             AND d.job_id IN (SELECT value FROM json_each(?))
             AND r.state = 'failed'
             AND r.recoverable_read = 0`,
        ).all(cycleId, JSON.stringify(ids)) as Array<{
          job_id: number;
          posting_result_json: string | null;
          error: string | null;
        }>;
        const retired: number[] = [];
        for (const row of rows) {
          const posting = readResumePostingResult(
            row.posting_result_json,
            row.error,
          );
          if (!posting) continue;
          sql(
            `INSERT INTO daily_run_preparations (cycle_id, job_id, reason, detail)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (cycle_id, job_id) DO UPDATE SET
               reason = COALESCE(daily_run_preparations.reason, excluded.reason),
               detail = COALESCE(daily_run_preparations.detail, excluded.detail)`,
          ).run(cycleId, row.job_id, posting.category, posting.reason);
          sql(
            `UPDATE daily_run_shortlist SET cycle_id = NULL
             WHERE job_id = ? AND cycle_id = ?`,
          ).run(row.job_id, cycleId);
          retired.push(row.job_id);
        }
        return retired;
      });
    },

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

    /** Confirmed sends recorded since the given local-day start (ADR 0079 #6). */
    countConfirmedSendsSince(startOfLocalDayMs: number): number {
      return sendUsageSince(startOfLocalDayMs).confirmed;
    },

    sendUsageSince,
    dailySendUsage,

    /**
     * Returns true when this job has an unsettled `outcome_uncertain` send
     * in either `applications` or the durable send ledger (`send_outcomes`/`send_keys`).
     * Hard invariant: never auto-requeue or replay uncertain sends.
     */
    hasUnsettledUncertainSend(jobId: number): boolean {
      if (hasAppUncertainSend(jobId)) return true;
      return readLedger().unsettled.has(String(jobId));
    },

    /**
     * Snapshot existing sends, site cooldowns and weekly employer usage.
     * A step left open on a different job belongs in Apply's history.
     */
    createCyclePreGate(options?: {
      nowMs?: number;
      employerWeeklyLimit?: number | null;
      queuedThisCycle?: readonly number[];
    }): {
      evaluate(
        candidate: DailyRunEligibleJobCandidate,
        reserve?: boolean,
      ): DailyRunPreGateDecision;
    } {
      const nowMs = options?.nowMs ?? Date.now();
      const rawLimit = options?.employerWeeklyLimit;
      const employerLimit =
        typeof rawLimit === "number" &&
        Number.isInteger(rawLimit) &&
        rawLimit >= 1
          ? rawLimit
          : null;
      const activeCooldowns = readActiveSiteQuotaCooldowns(sql, nowMs);
      const usedByEmployer =
        employerLimit !== null
          ? readEmployerPacingUsageMap(
              sql,
              nowMs,
              undefined,
              options?.queuedThisCycle,
            )
          : new Map<string, number>();
      const reservations = new Map<string, number>();
      const { sentOrUnsettled } = readLedger();

      return {
        evaluate: (
          candidate: DailyRunEligibleJobCandidate,
          reserve = true,
        ): DailyRunPreGateDecision => {
          const current = sql(
            `SELECT 1 FROM jobs j
             LEFT JOIN daily_run_shortlist own ON own.job_id = j.id
             WHERE j.id = ? AND ${DAILY_INTAKE}`,
          ).get(candidate.id);
          if (!current) {
            return "not_found_or_applied";
          }
          if (sentOrUnsettled.has(String(candidate.id))) {
            return "uncertain";
          }
          if (activeCooldowns.length > 0) {
            const targetOrigin =
              normalizeHttpOrigin(candidate.applyUrl) ??
              normalizeHttpOrigin(candidate.url);
            if (
              findMatchingSiteQuotaCooldown(
                activeCooldowns,
                targetOrigin,
                candidate.company,
              )
            ) {
              return "site_quota_cooldown";
            }
          }
          if (employerLimit !== null) {
            const key = normalizeEmployerKey(candidate.company);
            if (key) {
              const used = usedByEmployer.get(key) ?? 0;
              if (used >= employerLimit) {
                return "employer_pacing_limit";
              }
              const reserved = reservations.get(key) ?? 0;
              if (used + reserved >= employerLimit) return "employer_reserved";
              if (reserve) reservations.set(key, reserved + 1);
            }
          }
          return "allow";
        },
      };
    },

    /**
     * Prospective picks, not permission to shortlist. A deferred fit seen in
     * this search can request a refresh regardless of the earlier verdict.
     * For unseen backlog the earlier ranking remains a hint for what to view.
     * Refreshed jobs and unfinished Daily shortlists must match current `minFit`,
     * fit-model eligibility verdict, and `postedWithin` window (honoring
     * active-openings employer catalogs where open requisitions carry older
     * `posted_at` dates), ordered highest fit first.
     */
    findEligibleFoundJobCandidatesForCycle(
      input: DailyRunEligibleFoundJobsInput,
    ): DailyRunEligibleJobCandidate[] {
      const rows = sql(
        `SELECT j.id, j.stage, j.company, j.url, j.apply_url, j.posted_at, j.fit_score,
                d.fit_json, d.facts_json,
                r.state AS resume_state, r.recoverable_read AS resume_recoverable_read,
                r.posting_result_json AS resume_posting_result_json, r.error AS resume_error,
                (j.stage = 'found' AND j.fit_stale = 4 AND
                  (j.found_by = ? OR j.last_seen_by = ?)) AS rediscovered
         FROM jobs j
         JOIN job_details d ON d.job_id = j.id
         LEFT JOIN daily_run_shortlist own ON own.job_id = j.id
         LEFT JOIN resumes r ON r.job_id = j.id
         WHERE ${DAILY_INTAKE}
           ${input.wave ? "AND own.cycle_id = ? AND j.id IN (SELECT value FROM json_each(?))" : ""}
           AND j.hide_owner IS NOT 'closed_listing'
           AND coalesce(j.stage_note, '') NOT LIKE 'Closed:%'
           AND (rediscovered OR ? IS NULL OR j.fit_score >= ?)
           AND j.fit_stale IN (0, 4)
           AND j.fit_score >= 0
         ORDER BY j.fit_score DESC, CASE WHEN j.posted_at > 0 THEN j.posted_at ELSE j.found_at END DESC, j.found_at DESC, j.id DESC`,
      ).all(
        input.searchId ?? null,
        input.searchId ?? null,
        ...(input.wave
          ? [input.wave.cycleId, JSON.stringify(input.wave.ids)]
          : []),
        input.minFit,
        input.minFit,
      ) as Array<{
        id: number;
        stage: string;
        company: string;
        url: string;
        apply_url: string | null;
        posted_at: number;
        rediscovered: number | null;
        fit_score: number;
        fit_json: string | null;
        facts_json: string | null;
        resume_state: string | null;
        resume_recoverable_read: number | null;
        resume_posting_result_json: string | null;
        resume_error: string | null;
      }>;

      const postedAfterMs =
        typeof input.postedAfterMs === "number" &&
        Number.isFinite(input.postedAfterMs)
          ? input.postedAfterMs
          : null;

      const readJobCatalogUrls = (
        jobId: number,
      ): { sightingUrls: string[]; sourceUrls: string[] } => {
        const sightingRows = sql(
          `SELECT js.url, js.apply_url, s.url AS source_url
           FROM job_sightings js
           LEFT JOIN job_sites s ON CAST(s.id AS TEXT) = js.source_id
           WHERE js.job_id = ?`,
        ).all(jobId) as Array<{
          url: string;
          apply_url: string | null;
          source_url: string | null;
        }>;
        const sightingUrls: string[] = [];
        const sourceUrls: string[] = [];
        for (const sighting of sightingRows) {
          if (sighting.url) sightingUrls.push(sighting.url);
          if (sighting.apply_url) sightingUrls.push(sighting.apply_url);
          if (sighting.source_url) sourceUrls.push(sighting.source_url);
        }
        return { sightingUrls, sourceUrls };
      };

      const { sentOrUnsettled } = readLedger();
      const eligible: DailyRunEligibleJobCandidate[] = [];
      for (const row of rows) {
        if (
          !input.wave &&
          row.stage === "shortlisted" &&
          row.resume_state === "failed" &&
          row.resume_recoverable_read === 0 &&
          readResumePostingResult(
            row.resume_posting_result_json,
            row.resume_error,
          )
        ) {
          continue;
        }
        let fitClosed = false;
        let eligibilityLimited = false;
        if (row.fit_json) {
          try {
            const parsed = JSON.parse(row.fit_json) as {
              closed?: boolean;
              limit?: { kind?: string };
              eligibility?: { assessment?: string };
            };
            fitClosed = parsed.closed === true;
            eligibilityLimited =
              parsed.limit?.kind === "eligibility" ||
              parsed.eligibility?.assessment === "blocked";
          } catch {
            // Keep when fit_json is unreadable; score already passed.
          }
        }
        if (!row.rediscovered && (fitClosed || eligibilityLimited)) continue;
        let absentFromActiveFeed = false;
        if (row.facts_json) {
          try {
            const facts = JSON.parse(row.facts_json) as {
              activeFeedEvidence?: { absentFromLatestCompleteRead?: boolean };
            };
            absentFromActiveFeed =
              facts.activeFeedEvidence?.absentFromLatestCompleteRead === true;
          } catch {
            // Ignore malformed facts_json here.
          }
        }
        if (
          postedAfterMs !== null &&
          row.posted_at > 0 &&
          row.posted_at < postedAfterMs
        ) {
          const isActiveOpenings =
            !absentFromActiveFeed && input.isActiveOpeningsJob
              ? input.isActiveOpeningsJob({
                  url: row.url,
                  applyUrl: row.apply_url,
                  ...readJobCatalogUrls(row.id),
                })
              : false;
          if (!isActiveOpenings) continue;
        }
        if (sentOrUnsettled.has(String(row.id))) continue;
        eligible.push({
          id: row.id,
          company: row.company,
          url: row.url,
          applyUrl: row.apply_url,
          ...(row.rediscovered &&
          (fitClosed ||
            eligibilityLimited ||
            (input.minFit !== null && row.fit_score < input.minFit))
            ? { refreshOnly: true }
            : {}),
        });
      }
      return eligible;
    },

    /**
     * IDs for the same prospective wave, including fits still to request.
     */
    findEligibleFoundJobsForCycle(
      input: DailyRunEligibleFoundJobsInput,
    ): number[] {
      return this.findEligibleFoundJobCandidatesForCycle(input).map(
        (candidate) => candidate.id,
      );
    },
  };
}
