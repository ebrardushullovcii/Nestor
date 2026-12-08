import { z } from "zod";

import { ApplicationApplyModeSchema } from "./application-authority";
import { IsoDateTimeSchema } from "./base";

export {
  DAILY_RUN_ACTION_CHANNEL,
  DAILY_RUN_CHANGED_CHANNEL,
  DAILY_RUN_GET_CHANNEL,
  DAILY_RUN_SUBSCRIBE_CHANNEL,
  DAILY_RUN_UPDATE_CHANNEL,
} from "./ipc-channels";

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

export const DailyRunTriggerSchema = z.enum(["scheduled", "catch_up", "manual"]);
export type DailyRunTrigger = z.infer<typeof DailyRunTriggerSchema>;

export const DEFAULT_DAILY_RUN_TIME_LOCAL: DailyRunTimeLocal = "09:00";

export const DailyRunScheduleSchema = z.object({
  enabled: z.boolean().default(false),
  cadence: DailyRunCadenceSchema.default("daily"),
  timeLocal: DailyRunTimeLocalSchema.default(DEFAULT_DAILY_RUN_TIME_LOCAL),
  /** Optional numeric daily send cap counted by code (ADR 0079 #6); null means uncapped. */
  dailySendCap: z.number().int().min(1).max(1000).nullable().default(null),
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

export const DailyRunStateSchema = z.object({
  schedule: DailyRunScheduleSchema,
  activeCycle: DailyRunCycleSchema.nullable(),
  lastCycle: DailyRunCycleSchema.nullable(),
  /** Confirmed sends recorded today (local calendar day) for dailySendCap accounting. */
  sentToday: z.number().int().nonnegative(),
  /** Read-only mirror of Settings > Applying authority. */
  applyMode: ApplicationApplyModeSchema,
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
