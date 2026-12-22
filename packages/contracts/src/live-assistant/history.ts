import { z } from "zod";
import type { LiveSession } from "./session";

/** Calls in one page of the history. */
export const LIVE_HISTORY_PAGE = 25;
export const LiveHistoryQuerySchema = z.object({
  filter: z.string().trim().max(400),
  job: z
    .object({
      id: z.number().int().positive(),
      company: z.string(),
      title: z.string(),
    })
    .nullable(),
  offset: z.number().int().nonnegative().safe(),
});
export type LiveHistoryQuery = z.infer<typeof LiveHistoryQuerySchema>;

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
