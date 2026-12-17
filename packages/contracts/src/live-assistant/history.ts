import { z } from "zod";
import { NonEmptyStringSchema } from "../base";

export const LIVE_HISTORY_LIMITS = {
  sessions: 25,
  lines: 100,
  turns: 20,
} as const;
const offset = z.number().int().nonnegative().safe();
export const LiveHistoryQuerySchema = z.object({
  filter: z.string().trim().max(400),
  job: z
    .object({
      id: z.number().int().positive(),
      company: z.string(),
      title: z.string(),
    })
    .nullable(),
  offset,
});
export type LiveHistoryQuery = z.infer<typeof LiveHistoryQuerySchema>;

const page = z.object({
  lines: offset,
  turns: offset,
  only: z.enum(["lines", "turns"]).optional(),
});
export type LiveReviewPage = z.infer<typeof page>;
export const LiveReviewRequestSchema = z.object({
  sessionId: NonEmptyStringSchema,
  page: page.optional(),
});
