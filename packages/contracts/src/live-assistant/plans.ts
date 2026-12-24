import { z } from "zod";
import {
  LIVE_CONTEXT_LIMIT,
  LiveInterviewKey,
  LiveInterviewSchema,
  type LiveInterview,
  type LiveInterviewEntry,
} from "./interview";
import type { LiveJobLink } from "./session";
import {
  LiveSourcesSchema,
  type LiveSourceBridge,
  type LiveSources,
} from "./sources";

const JobLinkSchema = z.object({
  id: z.number().int().positive(),
  company: z.string(),
  title: z.string(),
});

/** What the person set for a call that hasn't started. The rest is as Nestor offers it. */
export interface LiveCallPlan extends Partial<LiveSources> {
  interview?: LiveInterview;
  job?: LiveJobLink | null;
  title?: string;
  context?: string;
}
const LiveCallPlanSchema = LiveSourcesSchema.extend({
  interview: LiveInterviewSchema,
  job: JobLinkSchema.nullable(),
  title: z.string().max(200),
  context: z.string().max(LIVE_CONTEXT_LIMIT),
})
  .partial()
  .transform((plan) => plan as LiveCallPlan);

/** Everything set for calls to come, so that a restart forgets none of it. */
export const LivePlansSchema = z.object({
  /** By `LiveInterviewKey`, or the id of an added round. "" is the next call without one. */
  calls: z.record(z.string().max(100), LiveCallPlanSchema),
  /** Rounds the person added; Job Finder doesn't have them. */
  rounds: z.array(
    z.object({
      id: z.string().min(1).max(100),
      job: JobLinkSchema,
      name: z.string().max(200),
    }),
  ),
});
export type LivePlans = z.infer<typeof LivePlansSchema>;
export type LiveAddedRound = LivePlans["rounds"][number];

type Calls = Readonly<Record<string, LiveCallPlan>>;
/** A round has another key once it gets its first date. What was set for it goes along. */
export function LivePlansDated(
  calls: Calls,
  entries: readonly LiveInterviewEntry[],
): Calls {
  const known = new Set(entries.map(LiveInterviewKey));
  let next = calls;
  for (const entry of entries) {
    const key = LiveInterviewKey(entry);
    const waiting = LiveInterviewKey({ ...entry, eventId: null });
    const { [waiting]: plan, ...others } = next;
    if (!plan || entry.done || known.has(waiting) || others[key]) continue;
    next = { ...others, [key]: plan };
  }
  return next;
}

/** What calls may use, and what was set for those to come. */
export interface LivePreparationBridge extends LiveSourceBridge {
  readPlans(): Promise<LivePlans>;
  savePlans(plans: LivePlans): Promise<void>;
}
