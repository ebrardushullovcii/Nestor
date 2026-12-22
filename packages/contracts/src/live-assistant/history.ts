import { z } from "zod";
import { NonEmptyStringSchema } from "../base";
import type { LiveSession } from "./session";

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

/** What a finished call still lacks. */
export type LiveCallNeed = "cut-off" | "summary" | "follow-up";

/** Counts and recent calls for the landing page, without any transcript. */
export interface LiveOverview {
  readonly month: {
    readonly interviews: number;
    readonly minutes: number;
    readonly answers: number;
  };
  readonly attention: ReadonlyArray<{
    readonly call: LiveSession;
    readonly need: LiveCallNeed;
  }>;
}
