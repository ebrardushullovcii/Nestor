import { z } from "zod";

/**
 * Unresolved `Needs you` items currently holding up applications for one
 * normalized employer. Surfaced as factual visibility before/when queueing
 * sibling roles and for grouping/filtering in Needs you.
 */
export const EmployerNeedsYouSummarySchema = z.object({
  company: z.string().min(1),
  employerKey: z.string().min(1),
  openTaskCount: z.number().int().positive(),
  questionCount: z.number().int().nonnegative(),
  accessCount: z.number().int().nonnegative(),
  waitingApplicationCount: z.number().int().positive(),
  samplePrompts: z.array(z.string().min(1)).max(5),
  taskIds: z.array(z.number().int().positive()).max(50),
});
export type EmployerNeedsYouSummary = z.infer<
  typeof EmployerNeedsYouSummarySchema
>;

/**
 * Notice returned when newly queued applications belong to an employer that
 * already has unresolved `Needs you` blockers on sibling applications.
 */
export const ApplyEmployerNeedsYouNoticeSchema =
  EmployerNeedsYouSummarySchema.extend({
    queuedJobIds: z.array(z.number().int().positive()),
  });
export type ApplyEmployerNeedsYouNotice = z.infer<
  typeof ApplyEmployerNeedsYouNoticeSchema
>;
