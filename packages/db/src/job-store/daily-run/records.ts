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
import { toIso } from "../shared/to-iso";

export type ScheduleRow = {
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

export type CycleRow = {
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

export function toSchedule(row: ScheduleRow | undefined): DailyRunSchedule {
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

export function toCycle(row: CycleRow): DailyRunCycle {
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

export interface DailyRunEligibleJobCandidate {
  id: number;
  company: string;
  url: string;
  applyUrl: string | null;
  /** Picked solely for a new assessment. No qualifying score to report yet. */
  refreshOnly?: true;
}

export interface DailyRunEligibleFoundJobsInput {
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
