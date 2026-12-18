import { z } from "zod";

import { ApplicationApplyModeSchema } from "./application-authority";
import type { ApplicationWorkState, ApplyJobSkip } from "./applications";
import { IsoDateTimeSchema } from "./base";
import type { JobSearchSettings, JobStage } from "./jobs";
import type { ResumePostingResult } from "./resumes";
import { JOB_FIT_BANDS } from "./plain-values";
import type { JobSearchSelectivity } from "./workspace";

export {
  DAILY_RUN_ACTION_CHANNEL,
  DAILY_RUN_CHANGED_CHANNEL,
  DAILY_RUN_GET_CHANNEL,
  DAILY_RUN_SUBSCRIBE_CHANNEL,
  DAILY_RUN_UPDATE_CHANNEL,
} from "./ipc-channels";

/** Explicit fit-score thresholds offered in the Daily run popover. */
export const DAILY_RUN_MIN_FIT_OPTIONS = [
  60,
  JOB_FIT_BANDS.good,
  75,
  JOB_FIT_BANDS.strong,
] as const;

/**
 * Resolves the effective minimum fit score for a Daily run cycle.
 * Uses the explicit `daily_run_schedule.min_fit` setting when chosen, otherwise
 * falls back to `profile_settings.ai_behavior_job_search_selectivity`
 * (defaulting to Good / 65+ when unset). Never inherits an ad-hoc manual search.
 */
export function resolveDailyRunMinFit(
  scheduleMinFit: number | null | undefined,
  selectivity: JobSearchSelectivity | null | undefined,
): number {
  if (
    typeof scheduleMinFit === "number" &&
    Number.isInteger(scheduleMinFit) &&
    scheduleMinFit >= 0 &&
    scheduleMinFit <= 100
  ) {
    return scheduleMinFit;
  }
  switch (selectivity) {
    case "best_matches":
      return JOB_FIT_BANDS.strong;
    case "wide_net":
      return 60;
    case "balanced":
    default:
      return JOB_FIT_BANDS.good;
  }
}

/** Maps a Daily run minimum fit threshold to the search runner's pickiness. */
export function dailyRunPickyForMinFit(
  minFit: number,
): JobSearchSettings["picky"] {
  if (minFit >= JOB_FIT_BANDS.strong) return "strict";
  if (minFit >= JOB_FIT_BANDS.good) return "balanced";
  return "open";
}

/** Cadence for unattended scheduled cycles. */
export const DailyRunCadenceSchema = z.enum(["daily"]);
export type DailyRunCadence = z.infer<typeof DailyRunCadenceSchema>;

/** 24-hour local wall-clock time (`HH:MM`, default `09:00`). */
export const DailyRunTimeLocalSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/u, "Use 24-hour local time (HH:MM).");
export type DailyRunTimeLocal = z.infer<typeof DailyRunTimeLocalSchema>;

export const dailyRunPhaseValues = [
  "idle",
  "searching",
  "scoring",
  "shortlisting",
  "writing_resumes",
  "applying",
  "paused",
  "stopping",
] as const;
export const DailyRunPhaseSchema = z.enum(dailyRunPhaseValues);
export type DailyRunPhase = z.infer<typeof DailyRunPhaseSchema>;

export const dailyRunCycleStatusValues = [
  "running",
  "paused",
  "completed",
  "stopped",
  "failed",
] as const;
export const DailyRunCycleStatusSchema = z.enum(dailyRunCycleStatusValues);
export type DailyRunCycleStatus = z.infer<typeof DailyRunCycleStatusSchema>;

export const DailyRunTriggerSchema = z.enum([
  "scheduled",
  "catch_up",
  "manual",
]);
export type DailyRunTrigger = z.infer<typeof DailyRunTriggerSchema>;

/** Posting-age windows offered in the Daily run popover. */
export const DAILY_RUN_POSTED_WITHIN_OPTIONS = [
  "week",
  "month",
  "any",
] as const;
export const DailyRunPostedWithinSchema = z.enum(
  DAILY_RUN_POSTED_WITHIN_OPTIONS,
);
export type DailyRunPostedWithin = z.infer<typeof DailyRunPostedWithinSchema>;
export const DEFAULT_DAILY_RUN_POSTED_WITHIN: DailyRunPostedWithin = "month";

export const DEFAULT_DAILY_RUN_TIME_LOCAL: DailyRunTimeLocal = "09:00";

export const DailyRunScheduleSchema = z.object({
  enabled: z.boolean().default(false),
  cadence: DailyRunCadenceSchema.default("daily"),
  timeLocal: DailyRunTimeLocalSchema.default(DEFAULT_DAILY_RUN_TIME_LOCAL),
  /** Optional numeric daily send cap counted by code (ADR 0079 #6); null means uncapped. */
  dailySendCap: z.number().int().min(1).max(1000).nullable().default(null),
  /** Optional explicit minimum fit score (0-100); null falls back to profile selectivity. */
  minFit: z.number().int().min(0).max(100).nullable().default(null),
  /** Posting-age filter for chronological boards during Daily run search (default: "month"). */
  postedWithin: DailyRunPostedWithinSchema.default(
    DEFAULT_DAILY_RUN_POSTED_WITHIN,
  ),
  nextRunAt: IsoDateTimeSchema.nullable().default(null),
  lastRunAt: IsoDateTimeSchema.nullable().default(null),
  activeCycleId: z.string().min(1).nullable().default(null),
});
export type DailyRunSchedule = z.infer<typeof DailyRunScheduleSchema>;

export const DailyRunCycleSchema = z.object({
  id: z.string().min(1),
  trigger: DailyRunTriggerSchema,
  status: DailyRunCycleStatusSchema,
  phase: DailyRunPhaseSchema,
  startedAt: IsoDateTimeSchema,
  finishedAt: IsoDateTimeSchema.nullable(),
  searchId: z.string().min(1).nullable(),
  foundCount: z.number().int().nonnegative(),
  shortlistedCount: z.number().int().nonnegative(),
  appliedCount: z.number().int().nonnegative(),
  sentCount: z.number().int().nonnegative(),
  needsYouCount: z.number().int().nonnegative(),
  skippedBlockedEmployersCount: z.number().int().nonnegative(),
  skippedCapCount: z.number().int().nonnegative(),
  error: z.string().nullable(),
});
export type DailyRunCycle = z.infer<typeof DailyRunCycleSchema>;

/** A form whose only open steps are parked can wait for the person. */
export type DailyRunApplicationState = ApplicationWorkState | "parked";

export type DailyPreparationReason =
  | ApplyJobSkip["reason"]
  | ResumePostingResult["category"]
  | "posting_unverified"
  | "not_queued";

/** The cycle counts are historical. Each linked application can change later. */
export interface DailyRunReport {
  cycle: DailyRunCycle;
  /** Linked search counters, separate from older candidates picked by Daily. */
  search: { added: number; merged: number; alreadySaved: number } | null;
  /** Jobs shortlisted by this run that never reached its Apply queue. */
  preparation: {
    counts: Partial<Record<DailyPreparationReason, number>>;
    total: number;
    missing: number;
    jobs: Array<{
      jobId: number;
      title: string;
      company: string;
      stage: JobStage;
      source: "run" | "current";
      reason: DailyPreparationReason;
      detail: string | null;
    }>;
  };
  previousCycleId: string | null;
  nextCycleId: string | null;
  current: Partial<Record<DailyRunApplicationState, number>>;
  /** Submissions dated after the cycle finished, across all report pages. */
  sentAfterRun: number;
  /**
   * Sends made before the cycle finished whose first confirmation came after
   * it, such as an uncertain send settled later. cycle.sentCount excludes them;
   * they count on the day they were sent and are not in sentAfterRun.
   */
  confirmedAfterRun: number;
  /** Distinct open tasks linked to this run. One task can cover several forms. */
  attention: {
    applications: number;
    questions: number;
    files: number;
    browserSteps: number;
    parked: number;
  };
  total: number;
  applications: Array<{
    id: number;
    jobId: number;
    title: string;
    company: string;
    location: string;
    state: DailyRunApplicationState;
    updatedAt: string;
    error: string | null;
  }>;
}

/**
 * Today's work that is not a confirmed send yet but takes a dailySendCap slot.
 * Each application counts once, under the first kind that applies:
 * - uncertain: a send attempted today whose outcome is still unknown
 * - sending: a send in progress
 * - review: a Fill in for me form from today's Daily runs, ready for review
 * - filling: a Send for me form, or a form from today's Daily runs, queued or being filled
 */
export const DailyRunHeldSlotsSchema = z.object({
  uncertain: z.number().int().nonnegative(),
  sending: z.number().int().nonnegative(),
  review: z.number().int().nonnegative(),
  filling: z.number().int().nonnegative(),
});
export type DailyRunHeldSlots = z.infer<typeof DailyRunHeldSlotsSchema>;
export const NO_DAILY_RUN_HELD_SLOTS: DailyRunHeldSlots = {
  uncertain: 0,
  sending: 0,
  review: 0,
  filling: 0,
};

export const DailyRunStateSchema = z.object({
  schedule: DailyRunScheduleSchema,
  activeCycle: DailyRunCycleSchema.nullable(),
  lastCycle: DailyRunCycleSchema.nullable(),
  /** Confirmed sends recorded today (local calendar day) for dailySendCap accounting. */
  sentToday: z.number().int().nonnegative(),
  /** Slots held today by unconfirmed work. Never includes sentToday. */
  heldToday: DailyRunHeldSlotsSchema.default(() => ({ ...NO_DAILY_RUN_HELD_SLOTS })),
  /** Read-only mirror of Settings > Applying authority. */
  applyMode: ApplicationApplyModeSchema,
  /** Effective minimum fit threshold used by Daily run cycles (explicit minFit or profile selectivity default). */
  effectiveMinFit: z.number().int().min(0).max(100).default(JOB_FIT_BANDS.good),
  /** Pending fit ratings remaining while the active Daily run cycle is in the scoring phase. */
  scoringRemaining: z.number().int().nonnegative().optional(),
  paused: z.boolean(),
  pauseReason: z.string().nullable(),
});
export type DailyRunState = z.infer<typeof DailyRunStateSchema>;

export const UpdateDailyRunInputSchema = z
  .object({
    enabled: z.boolean().optional(),
    cadence: DailyRunCadenceSchema.optional(),
    timeLocal: DailyRunTimeLocalSchema.optional(),
    dailySendCap: z.number().int().min(1).max(1000).nullable().optional(),
    minFit: z.number().int().min(0).max(100).nullable().optional(),
    postedWithin: DailyRunPostedWithinSchema.optional(),
  })
  .strict();
export type UpdateDailyRunInput = z.input<typeof UpdateDailyRunInputSchema>;

export const DailyRunActionInputSchema = z
  .object({
    action: z.enum(["run_now", "pause", "resume", "stop"]),
  })
  .strict();
export type DailyRunActionInput = z.input<typeof DailyRunActionInputSchema>;

/** Typed preload bridge for the in-app Daily run scheduler. */
export interface DesktopDailyRunBridge {
  getState(): Promise<DailyRunState>;
  update(input: UpdateDailyRunInput): Promise<DailyRunState>;
  action(input: DailyRunActionInput): Promise<DailyRunState>;
  onChange(listener: (state: DailyRunState) => void): () => void;
}
