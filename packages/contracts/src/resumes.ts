import { z } from "zod";

import {
  ApplicationLaneSchema,
  ApplicationReasonSchema,
} from "./application-lanes";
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

/** Structured reason behind a `person_exclusion` posting verdict. */
export const ResumePostingExclusionKindSchema = z.enum([
  "duplicate",
  "cooldown",
  "language",
]);
export type ResumePostingExclusionKind = z.infer<
  typeof ResumePostingExclusionKindSchema
>;

/** A live reader verdict, independent of the saved fit and writer state. */
export const ResumePostingResultSchema = z.object({
  category: z.enum([
    "place",
    "not_a_listing",
    "person_exclusion",
    "closed",
    "mismatch",
  ]),
  reason: z.string(),
  exclusionKind: ResumePostingExclusionKindSchema.optional(),
});
export type ResumePostingResult = z.infer<typeof ResumePostingResultSchema>;

/** Which pipeline step failed when a resume could not finish. */
export const ResumeFailureStageSchema = z.enum(["verify", "write"]);
export type ResumeFailureStage = z.infer<typeof ResumeFailureStageSchema>;

/** Structured failure cause captured at the moment the write or verification stopped. */
export const ResumeFailureKindSchema = z.enum([
  "site_protection",
  "auth_required",
  "manual_step_required",
  "unreadable",
  "discovery",
  "ai_access",
  "generation",
]);
export type ResumeFailureKind = z.infer<typeof ResumeFailureKindSchema>;

/** Structured AI account/route reason when `kind` is `ai_access`. */
export const ResumeFailureAccessReasonSchema = z.enum([
  "funding",
  "authentication",
  "permission",
  "route",
]);
export type ResumeFailureAccessReason = z.infer<
  typeof ResumeFailureAccessReasonSchema
>;

/** Structured evidence captured at the moment a resume write or posting check failed. */
export const ResumeFailureSchema = z.object({
  stage: ResumeFailureStageSchema,
  kind: ResumeFailureKindSchema,
  accessReason: ResumeFailureAccessReasonSchema.optional(),
  verifiedListing: z.boolean().optional(),
});
export type ResumeFailure = z.infer<typeof ResumeFailureSchema>;

// These are the field names used in Nestor's old "field: reason" records.
// Keep the writer and legacy reader on the same wire format.
const postingFields: Record<ResumePostingResult["category"], string> = {
  place: "The posting is region-ineligible",
  not_a_listing: "The posting is not accepting active applications",
  person_exclusion: "The posting is excluded for this candidate",
  closed: "The posting is closed",
  mismatch: "The listing opened a different role",
};
const mismatchHint = " Check the job link before writing its resume.";
const postingCategories = new Map(
  ResumePostingResultSchema.shape.category.options.map((category) => [
    postingFields[category],
    category,
  ]),
);

// The first version of pre-writer verification recorded this field before
// employer history became part of the broader person_exclusion result.
postingCategories.set("The posting is excluded by employer history or cooldown", "person_exclusion");

export function resumePostingMessage({
  category,
  reason,
}: ResumePostingResult): string {
  return `${postingFields[category]}: ${reason}${category === "mismatch" ? mismatchHint : ""}`;
}

export function legacyResumePostingResult(
  message: string,
): ResumePostingResult | undefined {
  const separator = message.indexOf(": ");
  if (separator < 0) return;
  const category = postingCategories.get(message.slice(0, separator));
  if (!category) return;
  let reason = message.slice(separator + 2);
  if (category === "mismatch") {
    if (!reason.endsWith(mismatchHint)) return;
    reason = reason.slice(0, -mismatchHint.length);
  }
  return reason ? { category, reason } : undefined;
}

/** What a list row shows about its resume. */
export const ResumeStatusSchema = z.object({
  level: ResumeLevelSchema,
  state: ResumeStateSchema,
  approvedAt: z.string().nullable(),
  error: z.string().nullable(),
  providerWaiting: z.boolean().optional(),
  recoverableRead: z.boolean().optional(),
  postingResult: ResumePostingResultSchema.optional(),
  failure: ResumeFailureSchema.optional(),
  failedAt: z.string().optional(),
});
export type ResumeStatus = z.infer<typeof ResumeStatusSchema>;

/**
 * The job's application while it is still in play, or once it failed or its
 * posting closed, so the job never returns to plain Approved as if nothing
 * had happened. `lane` and `reason` are the application's status as every
 * screen names it.
 */
export const ShortlistedApplicationSchema = z.object({
  id: z.number().int().positive(),
  lane: ApplicationLaneSchema,
  reason: ApplicationReasonSchema,
  /** The sentence Apply recorded when it could not finish or found the posting closed. */
  detail: z.string().nullable().optional(),
  /** When Apply last tried it. */
  triedAt: z.string().optional(),
});
export type ShortlistedApplication = z.infer<
  typeof ShortlistedApplicationSchema
>;

/**
 * An application that ended without sending and is not carried forward:
 * stopped, skipped, blocked, paused or marked not sent. `superseded` when the
 * job was approved or shortlisted again afterwards, so the ending is history.
 */
export const ShortlistedEndedApplicationSchema = z.object({
  id: z.number().int().positive(),
  reason: ApplicationReasonSchema,
  superseded: z.literal(true).optional(),
  /**
   * The list files this job under "Stopped or skipped" or "Marked as not
   * sent" because of this ending, so its row and its pane say so too, on
   * either tab. Absent while the resume has more to say first (it is being
   * written, failed, or waits for approval) or the job was approved again.
   */
  shown: z.literal(true).optional(),
});
export type ShortlistedEndedApplication = z.infer<
  typeof ShortlistedEndedApplicationSchema
>;

/** One Shortlisted row: the job and, once writing has started, its resume. */
export const ShortlistedRowSchema = JobRowSchema.extend({
  resume: ResumeStatusSchema.nullable(),
  application: ShortlistedApplicationSchema.nullable(),
  /** How this job's earlier application ended, when it has no application in play. */
  endedApplication: ShortlistedEndedApplicationSchema.nullable().optional(),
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
