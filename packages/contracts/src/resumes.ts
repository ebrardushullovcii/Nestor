import { z } from "zod";

import { EmployerNeedsYouSummarySchema } from "./employer-needs-you";
import { JobRowSchema } from "./jobs";
import type { ResumeDraft } from "./resume";

/**
 * How far a shortlisted job's resume moves toward the listing. `original`
 * sends the imported file as it is; the others write an editable resume from
 * the profile.
 */
export const resumeLevelValues = [
  "original",
  "light",
  "tailored",
  "aggressive",
] as const;
export const ResumeLevelSchema = z.enum(resumeLevelValues);
export type ResumeLevel = z.infer<typeof ResumeLevelSchema>;

/**
 * Where a shortlisted job's resume is. Approval is not a state: an approved
 * resume is `ready` with `approvedAt` set, and its job is in the `resume`
 * stage, where Apply takes it.
 */
export const resumeStateValues = [
  "queued",
  "writing",
  "ready",
  "failed",
] as const;
export const ResumeStateSchema = z.enum(resumeStateValues);
export type ResumeState = z.infer<typeof ResumeStateSchema>;

/** What a list row shows about its resume. */
export const ResumeStatusSchema = z.object({
  level: ResumeLevelSchema,
  state: ResumeStateSchema,
  approvedAt: z.string().nullable(),
  error: z.string().nullable(),
  providerWaiting: z.boolean().optional(),
  recoverableRead: z.boolean().optional(),
});
export type ResumeStatus = z.infer<typeof ResumeStatusSchema>;

/**
 * The job's newest application while Apply works on it: filling it in
 * (`applying`), filled and waiting for the person's Send (`ready`), waiting
 * on the person (`needs_you`), or stopped by a failure before anything was
 * sent (`failed`, with Apply's reason), so the job never returns to plain
 * Approved as if nothing had happened.
 */
export const ShortlistedApplicationSchema = z.object({
  id: z.number().int().positive(),
  /**
   * `uncertain`: Apply pressed Send but could not confirm it went through;
   * the person checks the site. Not "applying": no work is under way.
   */
  status: z.enum([
    "applying",
    "ready",
    "needs_you",
    "uncertain",
    "failed",
    "closed",
  ]),
  /** Why Apply could not finish; only for `failed`. */
  reason: z.string().nullable().optional(),
  /** When Apply last tried it. */
  triedAt: z.string().optional(),
});
export type ShortlistedApplication = z.infer<
  typeof ShortlistedApplicationSchema
>;

/** One Shortlisted row: the job and, once writing has started, its resume. */
export const ShortlistedRowSchema = JobRowSchema.extend({
  resume: ResumeStatusSchema.nullable(),
  application: ShortlistedApplicationSchema.nullable(),
  canApplyInBulk: z.boolean(),
  canApply: z.boolean().optional(),
  employerNeedsYou: EmployerNeedsYouSummarySchema.nullable().optional(),
});
export type ShortlistedRow = z.infer<typeof ShortlistedRowSchema>;

/** A job's resume as the editor opens it. */
export interface StoredResume extends ResumeStatus {
  jobId: number;
  /** Null for `original`, and until the first write finishes. */
  draft: ResumeDraft | null;
  updatedAt: string;
  /** The level the last level change replaced; Undo puts it back. */
  previousLevel: ResumeLevel | null;
  /** Identifies the exact level change its Undo belongs to. */
  levelChangeId: string | null;
  /** The approved PDF Apply attaches. */
  pdfPath: string | null;
  pdfSha256: string | null;
}
