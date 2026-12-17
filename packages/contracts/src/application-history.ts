import { z } from "zod";
import { ModelUsageTotalsSchema } from "./agent-timing";
import type { ApplicationRow, NeedsYouTask } from "./applications";
import type {
  SubmissionOutcomeEvidenceEntry,
  SubmissionOutcomeRecord,
} from "./application-authority";
import {
  ApplicationSendInvestigationSchema,
  SubmissionActionRequestSchema,
} from "./application-authority";
import type { TrackerEvent, TrackerStatus } from "./tracker";
import {
  ApplicationReviewAttachmentSchema,
  ApplicationReviewCardSchema,
} from "./apply";

const ApplicationProgressStepSchema = z.object({
  label: z.string().nullable(),
  index: z.number().int().nullable(),
  total: z.number().int().nullable(),
});

const ApplicationPrePressObservationSchema = z.object({
  pageUrl: z.string().url(),
  headings: z.array(z.string()),
  step: ApplicationProgressStepSchema,
  answeredFields: z.array(z.string()),
  missingRequiredFields: z.array(z.string()),
  invalidFields: z.array(z.string()),
});
export type ApplicationPrePressObservation = z.infer<
  typeof ApplicationPrePressObservationSchema
>;

export const ApplicationAfterPressObservationSchema = z.object({
  /**
   * The press that produced this read, or `observe` for a later read of the
   * employer page while that send was still uncertain (a delayed transition,
   * a follow-up interstitial, or a tab the press opened).
   */
  tool: z.enum(["submit_application", "click", "observe"]),
  requests: z.array(SubmissionActionRequestSchema),
  headings: z.array(z.string()).nullable(),
  sendControlPresent: z.boolean().nullable(),
  /** When the page was read. Absent on older rows and request-only rows. */
  observedAt: z.string().optional(),
  /** The page read, without query or fragment. */
  pageUrl: z.string().optional(),
  title: z.string().optional(),
  /** What the page said, as read for the model, with codes and secrets omitted. */
  pageText: z.string().optional(),
  validationErrors: z.array(z.string()).optional(),
  /** True when the page was in a different tab from the press. */
  otherTab: z.boolean().optional(),
});
export type ApplicationAfterPressObservation = z.infer<
  typeof ApplicationAfterPressObservationSchema
>;

/**
 * What became of one send call. A call refused before any press (a stale
 * control, a page Nestor could not read) never reached the employer and has
 * no ledger record; a pressed call has the ledger outcome it was given.
 */
export const ApplicationSendPressSchema = z
  .object({
    /** True only when the browser issued the press on the page. */
    issued: z.boolean(),
    /** The send ledger's outcome for this call; absent when none was written. */
    outcome: z
      .enum(["submitted", "not_submitted", "outcome_uncertain"])
      .optional(),
    /** The browser or orchestrator reason code, kept for the audit. */
    reason: z.string().min(1).max(80).optional(),
    /** The same fact in a plain sentence, saying whose failure it was. */
    explanation: z.string().min(1).optional(),
  })
  .strict();
export type ApplicationSendPress = z.infer<typeof ApplicationSendPressSchema>;

/** A receipt check's result, without private URLs, queries or message text. */
export const ApplicationUploadReceiptSchema =
  ApplicationReviewAttachmentSchema.extend({
    origin: z.string().url().optional(),
    pageUrl: z.string().url().optional(),
  }).strict();
export type ApplicationUploadReceipt = z.infer<
  typeof ApplicationUploadReceiptSchema
>;

export const ApplicationUploadInvalidationSchema = z
  .object({
    origin: z.string().url(),
    pageUrl: z.string().url().optional(),
    field: z.string().min(1).optional(),
    fileName: z.string().min(1),
    reason: z.enum(["removed", "replaced", "rejected"]),
  })
  .strict();
export type ApplicationUploadInvalidation = z.infer<
  typeof ApplicationUploadInvalidationSchema
>;

/** Last observed application page and form activity before a run ended. */
export const ApplicationAttemptProgressSchema = z.object({
  pageUrl: z.string().url(),
  step: ApplicationProgressStepSchema,
  filledFields: z.array(z.string()),
  filledValues: z
    .array(z.object({ field: z.string(), value: z.string() }))
    .optional(),
  investigations: z.array(ApplicationSendInvestigationSchema).optional(),
  uploadedFiles: z.array(
    z.object({
      field: z.string(),
      fileName: z.string(),
      documentId: z.string().optional(),
      origin: z.string().url().optional(),
      pageUrl: z.string().url().optional(),
    }),
  ),
  /** Verified upload receipts persisted per attempt, independent of page retention. */
  uploadReceipts: z.array(ApplicationUploadReceiptSchema).optional(),
  /** Explicit upload removals, replacements, or rejections observed in this attempt. */
  invalidatedUploadReceipts: z
    .array(ApplicationUploadInvalidationSchema)
    .optional(),
  /** Recorded before a send can consume this call, independently of later page reads. */
  sends: z
    .array(
      z.object({
        sendCallId: z.string(),
        /** Instruction supplied to Apply on this pick, never a finding of ineligibility. */
        eligibilityInstruction: z.enum(["always_apply", "confirmed_for_job"]).optional(),
        observation: ApplicationPrePressObservationSchema,
        review: ApplicationReviewCardSchema,
        afterPress: z.array(ApplicationAfterPressObservationSchema).optional(),
        press: ApplicationSendPressSchema.optional(),
      }),
    )
    .optional(),
  /** Incremental provider call and token totals observed during this attempt. */
  usage: ModelUsageTotalsSchema.optional(),
});

export type ApplicationAttemptProgress = z.infer<
  typeof ApplicationAttemptProgressSchema
>;

type HistoryOutcome = Pick<
  SubmissionOutcomeRecord,
  "outcome" | "attemptedAt" | "verifiedAt"
> & {
  idempotencyKey?: string;
  evidence: Pick<
    SubmissionOutcomeEvidenceEntry,
    "kind" | "observedAt" | "destination" | "summary" | "receiptCheck"
  >[];
};

/** Recorded history, with its source; missing records do not establish absence. */
export interface CandidateApplicationHistory {
  applications: (ApplicationRow & {
    source: "applications";
    url: string;
    applyUrl: string | null;
    /** Recorded form or confirmation URLs from application_details when present. */
    recordedUrls?: string[];
    /** Board identities remain separate from the form a listing led to. */
    listingIds?: { sourceId: string; sourceJobId: string }[];
    sightings?: { url?: string; applyUrl?: string }[];
    /** Form choices on a saved review are distinct from choices at a press. */
    reviewPageUrl?: string;
    reviewChoices?: { question: string; answer: string }[];
    sendForms?: {
      sendCallId: string;
      attempt: number;
      pageUrl?: string;
      issued?: boolean;
      reason?: string;
      choices?: { question: string; answer: string }[];
    }[];
    /** Unfinished steps on this attempt. These are neither answers nor proof of a send. */
    openSteps?: {
      taskId: number;
      kind: NeedsYouTask["kind"];
      siteOrigin: string | null;
      prompt: string;
      openedAt: string;
      parked: boolean;
    }[];
    /** Send facts for comparing postings. The full receipt is stored separately. */
    submissionOutcome: HistoryOutcome | null;
    /** Other presses, one effective receipt per call, without superseded revisions. */
    otherSendOutcomes?: HistoryOutcome[];
  })[];
  tracker: {
    source: "tracker";
    jobId: number;
    title: string;
    company: string;
    status: TrackerStatus;
    statusAt: string;
    appliedAt: string | null;
    events: TrackerEvent[];
  }[];
}
