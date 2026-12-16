import { z } from "zod";
import { SPEED_LIMIT_BOUNDS, speedLevelValues } from "./speed";

export const SpeedLevelSchema = z.enum(speedLevelValues);

const speedSearchPagesSchema = z
  .number()
  .int()
  .min(SPEED_LIMIT_BOUNDS.searchPages.min)
  .max(SPEED_LIMIT_BOUNDS.searchPages.max)
  .nullable();

const speedApplyAtOnceSchema = z
  .number()
  .int()
  .min(SPEED_LIMIT_BOUNDS.applyAtOnce.min)
  .max(SPEED_LIMIT_BOUNDS.applyAtOnce.max)
  .nullable();

const speedWaitingPagesSchema = z
  .number()
  .int()
  .min(SPEED_LIMIT_BOUNDS.waitingPages.min)
  .max(SPEED_LIMIT_BOUNDS.waitingPages.max)
  .nullable();

export const SpeedCustomLimitsSchema = z
  .object({
    searchPages: speedSearchPagesSchema.default(null),
    applyAtOnce: speedApplyAtOnceSchema.default(null),
    waitingPages: speedWaitingPagesSchema.default(null),
  })
  .strict();

export const SpeedCustomLimitsPatchSchema = z
  .object({
    searchPages: speedSearchPagesSchema.optional(),
    applyAtOnce: speedApplyAtOnceSchema.optional(),
    waitingPages: speedWaitingPagesSchema.optional(),
  })
  .strict();
