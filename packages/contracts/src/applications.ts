import {
  SavedOptionFallbackInputSchema,
  SavedOptionFallbackSchema,
} from "./profile";
import { SourceAccessReferenceSchema } from "./source-access";
import { optionalStoredField } from "./stored-json";
import { z } from "zod";
import { ApplicationQuestionAskReasonSchema } from "./application-question-reason";
import {
  CandidateAnswerKindSchema,
  ProfileAnswerTargetSchema,
} from "./profile";

import {
  ApplyEmployerNeedsYouNoticeSchema,
  EmployerNeedsYouSummarySchema,
} from "./employer-needs-you";
import { ResumeLevelSchema, ResumePostingResultSchema } from "./resumes";
import { IsoDateTimeSchema } from "./base";
import { JobIdSchema, JobSelectionSchema } from "./jobs";
import { ApplicationReviewCardSchema } from "./apply";
import {
  ApplyAlreadyAppliedSchema,
  ConsolidateQuestionIdsSchema,
  NeedsYouAnswerScopeSchema,
  NeedsYouFactLinksSchema,
  type NeedsYouAnswerScope,
  type NeedsYouFactLinks,
} from "./apply-send-outcome";
import {
  ApplicationApplyModeSchema,
  SubmissionOutcomeRecordSchema,
} from "./application-authority";

export const ApplyJobsInputSchema = z
  .object({
    selection: JobSelectionSchema,
    /**
     * Marks a default bulk choice. Ids represent a group rather than jobs
     * picked by name. A filter leaves already active, sent or blocked work
     * out of the requested batch.
     */
    bulk: z.boolean().optional(),
    /**
     * Opt-in bulk choice to leave out jobs whose employer already has
     * unresolved Needs you items waiting on sibling applications.
     */
    skipEmployersWithOpenNeedsYou: z.boolean().optional(),
    /**
     * Unattended background waves (such as Daily run) park Needs you access
     * items quietly via badges/lists without stealing window focus with the
     * embedded browser sheet.
     */
    quietNeedsYou: z.boolean().optional(),
  })
  .strict();
export type ApplyJobsInput = z.input<typeof ApplyJobsInputSchema>;

export const ApplyJobsResultSchema = z.object({
  queued: z.number().int().nonnegative(),
  /** Already queued, sent, or otherwise protected from another attempt. */
  unchanged: z.number().int().nonnegative(),
  /** Ids that are missing or whose resume is not ready yet (still writing or failed). */
  notReady: z.number().int().nonnegative(),
});
export type ApplyJobsResult = z.infer<typeof ApplyJobsResultSchema>;

export const applicationWorkStates = [
  "queued",
  "running",
  "needs_you",
  "ready",
  "submitting",
  "submitted",
  "stopped",
  "skipped",
  "blocked",
  "failed",
  "uncertain",
  "closed",
] as const;
export const ApplicationWorkStateSchema = z.enum(applicationWorkStates);
export type ApplicationWorkState = z.infer<typeof ApplicationWorkStateSchema>;

const ApplyJobSkipSchema = z.object({
  jobId: JobIdSchema,
  title: z.string().nullable(),
  company: z.string().nullable(),
  reason: z.enum([
    "job_missing",
    "job_moved",
    "resume_waiting",
    "resume_failed",
    "application_exists",
    "employer_needs_you",
    "employer_pacing_limit",
    "site_quota_cooldown",
  ]),
  applicationState: ApplicationWorkStateSchema.nullable(),
  postingResult: ResumePostingResultSchema.optional(),
  detail: z.string().nullable(),
});
export type ApplyJobSkip = z.infer<typeof ApplyJobSkipSchema>;

/** The queue decision, including the jobs Shortlisted needs to report. */
export const ApplyJobsQueueResultSchema = ApplyJobsResultSchema.extend({
  queuedJobIds: z.array(JobIdSchema),
  skipped: z.array(ApplyJobSkipSchema),
  employerNeedsYouNotices: z
    .array(ApplyEmployerNeedsYouNoticeSchema)
    .optional(),
});
export type ApplyJobsQueueResult = z.infer<typeof ApplyJobsQueueResultSchema>;

export const ApplicationIdSchema = z.number().int().positive();
export const ApplicationRowSchema = z.object({
  id: ApplicationIdSchema,
  jobId: JobIdSchema,
  mode: ApplicationApplyModeSchema,
  title: z.string(),
  company: z.string(),
  location: z.string(),
  state: ApplicationWorkStateSchema,
  /** Number of unresolved presses for this application in the review queue. */
  uncertainSendCount: z.number().int().positive().optional(),
  attempt: z.number().int().nonnegative(),
  queuedAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  submittedAt: IsoDateTimeSchema.nullable(),
  error: z.string().nullable(),
});
export type ApplicationRow = z.infer<typeof ApplicationRowSchema>;
export const ApplicationTargetSchema = z
  .object({ id: ApplicationIdSchema })
  .strict();
export type ApplicationTarget = z.infer<typeof ApplicationTargetSchema>;
export const ApplicationCommandResultSchema = z.boolean();
export const OpenApplicationResultSchema = z.object({
  opened: z.boolean(),
  retained: z.boolean(),
});
export type OpenApplicationResult = z.infer<typeof OpenApplicationResultSchema>;
/** The person's report only; this command never sends an application. */
export const ReportApplicationSendInputSchema = z
  .object({ id: ApplicationIdSchema, sent: z.boolean() })
  .strict();
export type ReportApplicationSendInput = z.infer<
  typeof ReportApplicationSendInputSchema
>;
/** The person checked the site after a send the app could not confirm. */
export const ResolveUncertainSendInputSchema = z
  .object({ id: ApplicationIdSchema, sent: z.boolean() })
  .strict();
export type ResolveUncertainSendInput = z.infer<
  typeof ResolveUncertainSendInputSchema
>;
/** Outcome of an AI verification-only check on an uncertain send (never re-submits). */
export const CheckUncertainSendResultSchema = z.object({
  checked: z.boolean(),
  state: ApplicationWorkStateSchema.nullable(),
  outcome: z
    .enum(["submitted", "not_submitted", "outcome_uncertain"])
    .nullable(),
  summary: z.string().nullable(),
});
export type CheckUncertainSendResult = z.infer<
  typeof CheckUncertainSendResultSchema
>;
export const ApplicationsForJobsInputSchema = z
  .object({ jobIds: z.array(JobIdSchema).max(200) })
  .strict();
export type ApplicationsForJobsInput = z.infer<
  typeof ApplicationsForJobsInputSchema
>;
const sentResumeMetadata = {
  level: ResumeLevelSchema.nullable(),
  textContent: z.string().nullable(),
};
const archivedResumeMetadata = {
  ...sentResumeMetadata,
  available: z.literal(true),
  fileName: z.string().min(1),
  matchesPreflightHash: z.boolean(),
};

export const SentResumeSchema = z.discriminatedUnion("provenance", [
  z
    .object({
      ...sentResumeMetadata,
      provenance: z.literal("verified_sent_pdf"),
      available: z.literal(true),
      fileName: z.string().min(1),
    })
    .strict(),
  z
    .object({
      ...archivedResumeMetadata,
      provenance: z.literal("archived_attachment_unconfirmed"),
    })
    .strict(),
  z
    .object({
      ...archivedResumeMetadata,
      provenance: z.literal("archived_no_pdf_upload_recorded"),
    })
    .strict(),
  z
    .object({
      ...sentResumeMetadata,
      provenance: z.literal("unavailable"),
      available: z.literal(false),
      fileName: z.string().min(1).nullable(),
    })
    .strict(),
]);
export type SentResume = z.infer<typeof SentResumeSchema>;

export const ApplicationResumeActionResultSchema = z.enum([
  "opened",
  "revealed",
  "unavailable",
  "failed",
]);
export type ApplicationResumeActionResult = z.infer<
  typeof ApplicationResumeActionResultSchema
>;

export const ApplicationDetailsSchema = z.object({
  application: ApplicationRowSchema,
  summary: z.string().nullable(),
  detail: z.string().nullable(),
  resumeFileName: z.string().nullable(),
  /**
   * Where that resume file is on this computer, so the person can find and
   * attach it when they finish the application in their own browser.
   */
  resumeFilePath: z.string().nullable().optional(),
  /** Entries in reviewCard.attachments linked to the prepared résumé by bytes or document identity. */
  resumeAttachmentIndexes: z.array(z.number().int().nonnegative()).optional(),
  sentResume: SentResumeSchema.nullish(),
  /** A recorded upload on an earlier send attempt, separate from this receipt. */
  earlierPdfUpload: z
    .object({
      attempt: z.number().int().positive(),
      recordedAt: z.string(),
      fileName: z.string().min(1),
    })
    .optional(),
  reviewCard: ApplicationReviewCardSchema.nullable(),
  receipt: SubmissionOutcomeRecordSchema.nullable(),
  otherSendReceipts: z.array(SubmissionOutcomeRecordSchema).optional(),
  /** The employer site showed a prior submission for this posting. */
  alreadyApplied: ApplyAlreadyAppliedSchema.optional(),
  /** Recorded form work from the earlier attempt that pressed an unconfirmed Send. */
  earlierSendForm: z
    .object({
      filledFieldCount: z.number().int().nonnegative(),
      attachedFileNames: z.array(z.string()),
    })
    .optional(),
  /**
   * The run's recorded reason for a sign-in step it handed to the person
   * (such as access a sign-in provider asks for beyond basic profile), as
   * the policy worded it. Null for any other stop.
   */
  accessDetail: z.string().nullable().optional(),
});
export type ApplicationDetails = z.infer<typeof ApplicationDetailsSchema>;
export const ApplicationPreparationUpdateSchema = z
  .object({
    id: ApplicationIdSchema,
    attempt: z.number().int().positive(),
    state: z.enum(["ready", "failed", "closed", "stopped"]),
    error: z.string().optional(),
  })
  .strict();
export type ApplicationPreparationUpdate = z.infer<
  typeof ApplicationPreparationUpdateSchema
>;

export const ApplicationListQuerySchema = z
  .object({
    state: ApplicationWorkStateSchema.nullable().default(null),
    cursor: z.string().max(200).nullable().default(null),
    limit: z.number().int().min(1).max(200).default(50),
  })
  .strict();
export type ApplicationListQuery = z.input<typeof ApplicationListQuerySchema>;
export const ApplicationListPageSchema = z.object({
  rows: z.array(
    ApplicationRowSchema.extend({
      /** Ready list only. The recorded attempt has no filled form to review. */
      unfilledReady: z.literal(true).optional(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type ApplicationListPage = z.infer<typeof ApplicationListPageSchema>;

export const NeedsYouKindSchema = z.enum([
  "question",
  "sign_in",
  "captcha",
  "mfa",
  "other",
]);
export type NeedsYouKind = z.infer<typeof NeedsYouKindSchema>;

/** The producer supplies a semantic key and a country code or site when relevant. */
export const FormAnswerScopeSchema = z
  .object({
    country: z
      .string()
      .trim()
      .regex(
        /^(?:[a-z]{2})?$/iu,
        "Use a two-letter country code, or leave a global answer unscoped.",
      )
      .default("")
      .transform((v) => v.toUpperCase()),
    siteOrigin: z
      .string()
      .url()
      .or(z.literal(""))
      .refine((v) => v === "" || /^https?:\/\//iu.test(v))
      .default("")
      .transform((v) => (v ? new URL(v).origin : "")),
  })
  .strict();
export type FormAnswerScope = z.infer<typeof FormAnswerScopeSchema>;

export {
  NeedsYouAnswerScopeSchema,
  NeedsYouFactLinksSchema,
  type NeedsYouAnswerScope,
  type NeedsYouFactLinks,
};

export const NeedsYouTaskSchema = z.object({
  askReason: ApplicationQuestionAskReasonSchema.optional(),
  id: z.number().int().positive(),
  kind: NeedsYouKindSchema,
  key: z.string().min(1),
  scope: FormAnswerScopeSchema,
  prompt: z.string(),
  /** `multi_choice` answers are a JSON array of the chosen options (see `formatMultiChoiceAnswer`). */
  input: z.enum([
    "text",
    "boolean",
    "choice",
    "multi_choice",
    "number",
    "file",
  ]),
  options: z.array(z.string()),
  openedAt: IsoDateTimeSchema,
  source: SourceAccessReferenceSchema.optional(),
  blockedUrl: optionalStoredField(z.string().url().nullable(), null),
  /** The page for a model handoff in Nestor's browser. */
  pageUrl: z.string().url().nullish(),
  /** The application waiting on it (the first, when several are) and how many. */
  waitingFor: z
    .object({
      company: z.string(),
      title: z.string(),
      count: z.number().int().positive(),
    })
    .optional(),
  ...NeedsYouFactLinksSchema.shape,
  /** Set aside by the person for later; it never holds up other jobs at the employer. */
  parkedAt: IsoDateTimeSchema.optional(),
});
export type NeedsYouTask = z.infer<typeof NeedsYouTaskSchema>;

/** Empty means unrestricted by country. Null means the answer belongs to the
 * waiting application(s) because a country alone cannot express its scope. */
export function reusableAnswerCountry(
  task: Pick<NeedsYouTask, "scope" | "askReason">,
): string | null {
  const eligibility = task.askReason?.eligibilityContext;
  if (eligibility?.jobId != null) return null;
  return (
    eligibility?.country || task.scope.country || (eligibility ? null : "")
  );
}

/**
 * The chosen options of a "select all that apply" answer, or null when the
 * text is not one. A lone option counts as a one-option selection.
 */
export function parseMultiChoiceAnswer(
  answer: string,
  options: readonly string[],
): string[] | null {
  const text = answer.trim();
  let chosen: unknown;
  try {
    chosen = text.startsWith("[") ? JSON.parse(text) : [text];
  } catch {
    return null;
  }
  if (
    !Array.isArray(chosen) ||
    chosen.length === 0 ||
    !chosen.every(
      (option) => typeof option === "string" && options.includes(option),
    )
  )
    return null;
  const picked = new Set<unknown>(chosen);
  return options.filter((option) => picked.has(option));
}
/** The one stored form of a multi_choice answer: a JSON array, in the form's option order. */
export function formatMultiChoiceAnswer(
  chosen: readonly string[],
  options: readonly string[],
): string {
  return JSON.stringify(options.filter((option) => chosen.includes(option)));
}

export const NeedsYouCountsSchema = z.object({
  // Per-kind totals include parked items so All items can still page them.
  parked: z.number().int().nonnegative().optional(),
  applicationActions: z.number().int().nonnegative().optional(),
  question: z.number().int().nonnegative(),
  sign_in: z.number().int().nonnegative(),
  captcha: z.number().int().nonnegative(),
  mfa: z.number().int().nonnegative(),
  other: z.number().int().nonnegative().default(0),
  saved: z.number().int().nonnegative(),
});
export type NeedsYouCounts = z.infer<typeof NeedsYouCountsSchema>;
/** Unfiltered Workbench totals. Parked items stay in All items and the
 * application list supplies the ready and uncertain rows separately. */
export function needsYouWorkload(counts: NeedsYouCounts) {
  const parked = counts.parked ?? 0;
  const applicationActions = counts.applicationActions ?? 0;
  const activeTasks =
    counts.question +
    counts.sign_in +
    counts.captcha +
    counts.mfa +
    counts.other -
    parked;
  return {
    activeTasks,
    parked,
    applicationActions,
    total: activeTasks + applicationActions,
  };
}
export const NeedsYouPageSchema = z.object({
  rows: z.array(NeedsYouTaskSchema),
  nextCursor: z.number().int().positive().nullable(),
  total: z.number().int().nonnegative(),
  totalCapped: z.boolean(),
  counts: NeedsYouCountsSchema,
  employerSummaries: z.array(EmployerNeedsYouSummarySchema).optional(),
});
export type NeedsYouPage = z.infer<typeof NeedsYouPageSchema>;

export const RequestNeedsYouInputSchema = NeedsYouTaskSchema.omit({
  id: true,
  openedAt: true,
  source: true,
  waitingFor: true,
  parkedAt: true,
})
  .extend({
    applicationId: ApplicationIdSchema,
    attempt: z.number().int().positive(),
    fieldKey: z.string().min(1).max(500),
    existingQuestionId: z.number().int().positive().optional(),
    consolidateQuestionIds: ConsolidateQuestionIdsSchema.optional(),
    /** Reuse the same fact across input formats; country-dependent questions stay exact. */
    reusePrompt: z.boolean().default(false),
  })
  .strict()
  .refine(
    (input) =>
      input.consolidateQuestionIds === undefined ||
      (input.kind === "question" && input.existingQuestionId !== undefined),
    {
      path: ["consolidateQuestionIds"],
      message: "Name the surviving existingQuestionId.",
    },
  );
export type RequestNeedsYouInput = z.input<typeof RequestNeedsYouInputSchema>;
export const RequestNeedsYouResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("stale") }),
  z.object({ status: z.literal("answered"), answer: z.string() }),
  z.object({ status: z.literal("needs_you"), task: NeedsYouTaskSchema }),
]);
export type RequestNeedsYouResult = z.infer<typeof RequestNeedsYouResultSchema>;

export const NeedsYouListQuerySchema = z
  .object({
    kind: NeedsYouKindSchema.nullable().default(null),
    /**
     * `applications`: items that hold up an application. `sites`: job sites
     * search could not read until the person signs in. Null lists both.
     */
    group: z.enum(["applications", "sites"]).nullable().default(null),
    text: z.string().trim().max(200).default(""),
    employer: z.string().trim().max(200).default(""),
    after: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(200).default(50),
  })
  .strict();
export type NeedsYouListQuery = z.input<typeof NeedsYouListQuerySchema>;

export const AnswerNeedsYouInputSchema = z
  .object({
    id: z.number().int().positive(),
    answer: z.string().min(1).max(20000),
    remember: z.boolean(),
    /**
     * `global` saves across sites within the question's country (and the
     * Profile when `profileTarget` is given) and continues every open item
     * linked to the same fact. Job-specific or unresolved eligibility stays
     * with the waiting applications. Omitted keeps `remember`'s own scope.
     */
    answerScope: NeedsYouAnswerScopeSchema.optional(),
    /** The exact waiting roles at one company that get the answer. */
    applicationIds: z.array(z.number().int().positive()).min(1).optional(),
    profileTarget: ProfileAnswerTargetSchema.optional(),
  })
  .strict();
export type AnswerNeedsYouInput = z.infer<typeof AnswerNeedsYouInputSchema>;
export const AnswerNeedsYouResultSchema = z.object({
  resolved: z.boolean(),
  queued: z.number().int().nonnegative(),
});
export type AnswerNeedsYouResult = z.infer<typeof AnswerNeedsYouResultSchema>;

/** Synthetic preconditions for the isolated desktop verification instance. */
export const ApplicationStoreDemoInputSchema = z
  .object({
    sourceUrl: z.string().url(),
    trackApplications: z.boolean().optional(),
  })
  .strict();
export const ApplicationStoreDemoResultSchema = z.object({
  approvedIds: z.array(JobIdSchema),
  unapprovedId: JobIdSchema,
});
export type ApplicationStoreDemoResult = z.infer<
  typeof ApplicationStoreDemoResultSchema
>;

export const NeedsYouDraftSchema = z.object({
  answer: z.string().max(20000),
  remember: z.boolean(),
  revision: z.number().int().nonnegative(),
});
export type NeedsYouDraft = z.infer<typeof NeedsYouDraftSchema>;
/** Which roles and destination the person was editing. Never an answer or authorization. */
export const WorkbenchDraftSchema = NeedsYouDraftSchema.extend({
  workbench: z
    .object({
      applicationIds: z.array(z.number().int().positive()),
      taskIds: z.array(z.number().int().positive()).min(1).optional(),
      profileTarget: ProfileAnswerTargetSchema.nullable(),
    })
    .optional(),
});
export type WorkbenchDraft = z.infer<typeof WorkbenchDraftSchema>;
export const SaveNeedsYouDraftInputSchema = WorkbenchDraftSchema.extend({
  id: z.number().int().positive(),
}).strict();
export type SaveNeedsYouDraftInput = z.infer<
  typeof SaveNeedsYouDraftInputSchema
>;
export const SaveNeedsYouDraftResultSchema = z.object({
  saved: z.boolean(),
  revision: z.number().int().nonnegative(),
});
export type SaveNeedsYouDraftResult = z.infer<
  typeof SaveNeedsYouDraftResultSchema
>;
export const NeedsYouDetailsSchema = z.object({
  /** A handback has been requested but the worker has yet to claim it. */
  checkPending: z.boolean().optional(),
  task: NeedsYouTaskSchema,
  applications: z.array(
    ApplicationRowSchema.pick({
      id: true,
      jobId: true,
      title: true,
      company: true,
      location: true,
      state: true,
    }),
  ),
  draft: WorkbenchDraftSchema.nullable(),
});
export type NeedsYouDetails = z.infer<typeof NeedsYouDetailsSchema>;
export const SavedFormAnswerSummarySchema = z.object({
  optionFallback: optionalStoredField(
    SavedOptionFallbackSchema.nullable(),
    null,
  ),
  key: z.string().min(1),
  kind: CandidateAnswerKindSchema,
  label: z.string(),
  needsConfirmation: z.boolean(),
  id: z.number().int().positive(),
  prompt: z.string(),
  preview: z.string(),
  scope: FormAnswerScopeSchema,
  input: NeedsYouTaskSchema.shape.input,
  updatedAt: IsoDateTimeSchema,
});
export type SavedFormAnswerSummary = z.infer<
  typeof SavedFormAnswerSummarySchema
>;
export const SavedFormAnswerSchema = SavedFormAnswerSummarySchema.extend({
  answer: z.string(),
  options: z.array(z.string()),
  roleFamilies: z.array(z.string()),
  proofEntryIds: z.array(z.string()),
});
export type SavedFormAnswer = z.infer<typeof SavedFormAnswerSchema>;
export const SavedFormAnswersQuerySchema = z
  .object({
    after: z.number().int().nonnegative().default(0),
    text: z.string().trim().max(200).default(""),
    limit: z.number().int().min(1).max(200).default(50),
    /** true: only answers kept to one site; false: only answers for every site. */
    siteScoped: z.boolean().optional(),
  })
  .strict();
export type SavedFormAnswersQuery = z.input<typeof SavedFormAnswersQuerySchema>;
export const SavedFormAnswersPageSchema = z.object({
  rows: z.array(SavedFormAnswerSummarySchema),
  nextCursor: z.number().int().positive().nullable(),
  total: z.number().int().nonnegative(),
  totalCapped: z.boolean(),
});
export type SavedFormAnswersPage = z.infer<typeof SavedFormAnswersPageSchema>;
export const SaveFormAnswerInputSchema = z
  .object({
    optionFallback: SavedOptionFallbackInputSchema.nullable().optional(),
    id: z.number().int().positive(),
    answer: z.string().trim().min(1).max(20000),
  })
  .strict();
export type SaveFormAnswerInput = z.infer<typeof SaveFormAnswerInputSchema>;
export const CreateFormAnswerInputSchema = z
  .object({
    optionFallback: SavedOptionFallbackInputSchema.nullable().optional(),
    prompt: z.string().trim().min(1).max(2000),
    answer: z.string().trim().min(1).max(20000),
  })
  .strict();
export type CreateFormAnswerInput = z.infer<typeof CreateFormAnswerInputSchema>;
export const RememberFormAnswerInputSchema = NeedsYouTaskSchema.pick({
  key: true,
  scope: true,
  prompt: true,
  input: true,
  options: true,
})
  .extend({
    optionFallback: SavedOptionFallbackInputSchema.nullable().optional(),
    answer: z.string().trim().min(1).max(20000),
    kind: CandidateAnswerKindSchema.default("other"),
    label: z.string().trim().max(2000).default(""),
    roleFamilies: z.array(z.string().trim().min(1)).max(100).default([]),
    proofEntryIds: z.array(z.string().trim().min(1)).max(100).default([]),
    needsConfirmation: z.boolean().default(false),
  })
  .strict();
export type RememberFormAnswerInput = z.input<
  typeof RememberFormAnswerInputSchema
>;
export interface FormAnswerLookup {
  key: string;
  /** Hiring country for the exact question, when known. */
  country?: string | undefined;
  prompt: string;
  reusePrompt: boolean;
  kind?: z.infer<typeof CandidateAnswerKindSchema>;
}
export interface FormAnswerMatch {
  optionFallback?: z.infer<typeof SavedOptionFallbackSchema> | null;
  id: string;
  key: string;
  prompt: string;
  answer: string;
  local: boolean;
  kind?: z.infer<typeof CandidateAnswerKindSchema>;
  roleFamilies?: string[];
  proofEntryIds?: string[];
}
/** Progress counters are chrome; the section can distinguish equal labels. */
export function cleanFormQuestionPrompt(value: string): string {
  const parts = value
    .trim()
    .replace(/^application\s*-\s*/iu, "")
    .split(/\s*[—–]\s*|\s+-\s+|\r?\n/u);
  while (parts.length) {
    if (/^(?:job\s+)?application(?:\s+form)?$/iu.test(parts[0]!.trim())) {
      parts.shift();
      continue;
    }
    const step = /^step\s+\d+\s*(?:of|\/)\s*\d+\b\s*[:.…]*\s*(.*)$/iu.exec(
      parts[0]!,
    );
    if (!step) break;
    const section = step[1]!.trim();
    if (section) {
      parts[0] = section;
      break;
    }
    parts.shift();
  }
  return parts.join(" — ").trim();
}

export function normalizeFormQuestionPrompt(value: string): string {
  return (cleanFormQuestionPrompt(value) || value)
    .toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
export const ForgetFormAnswersInputSchema = z.union([
  z
    .object({ ids: z.array(z.number().int().positive()).min(1).max(2000) })
    .strict(),
  z
    .object({
      filter: z.object({ text: z.string().trim().max(200) }).strict(),
      except: z.array(z.number().int().positive()).max(2000),
    })
    .strict(),
]);
export type ForgetFormAnswersInput = z.infer<
  typeof ForgetFormAnswersInputSchema
>;

export const SavedFormAnswerKeySchema = z
  .object({
    key: z.string().trim().min(1).max(500),
    scope: FormAnswerScopeSchema.default({}),
  })
  .strict();
export type SavedFormAnswerKey = z.input<typeof SavedFormAnswerKeySchema>;

export const UpsertSavedFormAnswerInputSchema =
  RememberFormAnswerInputSchema.extend({
    scope: FormAnswerScopeSchema.default({}),
    input: NeedsYouTaskSchema.shape.input.default("text"),
    options: z.array(z.string()).default([]),
  }).strict();
export type UpsertSavedFormAnswerInput = z.input<
  typeof UpsertSavedFormAnswerInputSchema
>;

/** The kind of saved answer each reusable resume-import answer becomes. */
const RESUME_IMPORT_ANSWER_KINDS: Readonly<
  Record<string, z.infer<typeof CandidateAnswerKindSchema>>
> = {
  workAuthorization: "work_authorization",
  visaSponsorship: "visa_sponsorship",
  relocation: "relocation",
  travel: "travel",
  noticePeriod: "notice_period",
  availability: "availability",
  salaryExpectations: "salary_expectation",
  selfIntroduction: "self_intro",
  careerTransition: "career_transition",
};
/** A resume import's `answer_bank` suggestion is saved in Needs you under this key. */
export function resumeImportAnswer(
  targetKey: string,
): { key: string; kind: z.infer<typeof CandidateAnswerKindSchema> } | null {
  const kind = RESUME_IMPORT_ANSWER_KINDS[targetKey];
  return kind ? { key: `resume_import:${kind}`, kind } : null;
}

/** What a person answers an upload item with once the file is attached on the site. */
export const UPLOAD_ATTACHED_ANSWER = "Attached on the site";
/** An upload item: the files one form refused, or never confirmed, as Apply words it. */
/**
 * Fill in for me hands the form's own button (Next, Continue, Save) to the
 * person. Their answer says they pressed it; the run then continues on the
 * page they reached.
 */
export const STEP_PRESSED_ANSWER = "Pressed on the site";
export const isStepHandoverPrompt = (prompt: string): boolean =>
  /^Press .+ on the site, then continue$/u.test(prompt);
export const isUploadRepairPrompt = (prompt: string): boolean =>
  /— upload (?:failed|not confirmed)$/u.test(prompt);
