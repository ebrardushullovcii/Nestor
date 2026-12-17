import { z } from "zod";

import { IsoDateTimeSchema, NonEmptyStringSchema } from "./base";
import { CandidateAssetSchema } from "./candidate-assets";

/** Both catalog entries point to the same job résumé version. A .docx
 * extension on an arbitrary asset does not make it a résumé. */
export function resumeDocumentReference(
  documentId: string | undefined,
  isKnownArtifact?: (id: string) => boolean,
): { artifactId: string; format: "pdf" | "docx" } | null {
  if (!documentId) return null;
  const pdfPrefix = "document_resume_";
  const assetPrefix = "document_asset_";
  const wordSuffix = "_docx";
  if (documentId.startsWith(pdfPrefix) && documentId.length > pdfPrefix.length)
    return { artifactId: documentId.slice(pdfPrefix.length), format: "pdf" };
  if (documentId.startsWith(assetPrefix) && documentId.endsWith(wordSuffix)) {
    const artifactId = documentId.slice(assetPrefix.length, -wordSuffix.length);
    if (artifactId.startsWith("resume_") || (artifactId && isKnownArtifact?.(artifactId)))
      return { artifactId, format: "docx" };
  }
  return null;
}

/** Older cards may contain both sides of a file replacement. Apply and the
 * receipt must read the same upload first. Array order breaks ties on cards
 * from before upload timestamps were recorded. */
export function preferredUploadOrder<T extends {
  retained?: boolean | undefined;
  uploadedAt?: string | undefined;
}>(files: readonly T[]): T[] {
  return [...files].reverse().sort((a, b) => {
    if (Boolean(a.retained) !== Boolean(b.retained)) return a.retained ? 1 : -1;
    if (!a.uploadedAt || !b.uploadedAt) return 0;
    return Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt);
  });
}

export const ApplicationDocumentKindSchema = z.enum([
  "cover_letter",
  "short_response",
]);
export type ApplicationDocumentKind = z.infer<
  typeof ApplicationDocumentKindSchema
>;

export const ApplicationDocumentStatusSchema = z.enum([
  "proposed",
  "approved",
  "exported",
]);
export type ApplicationDocumentStatus = z.infer<
  typeof ApplicationDocumentStatusSchema
>;

export const ApplicationDocumentJobLineageSchema = z.object({
  jobId: NonEmptyStringSchema,
  /**
   * Null for the job's own letter, saved in Shortlisted before any
   * application exists. Apply uses it for this job unless the application
   * has its own edit.
   */
  applicationRecordId: NonEmptyStringSchema.nullable(),
  sourceJobId: NonEmptyStringSchema,
  canonicalUrl: z.string().url(),
  title: NonEmptyStringSchema,
  company: NonEmptyStringSchema,
  jobDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ApplicationDocumentJobLineage = z.infer<
  typeof ApplicationDocumentJobLineageSchema
>;

export const ApplicationDocumentQuestionLineageSchema = z.object({
  runId: NonEmptyStringSchema,
  questionId: NonEmptyStringSchema,
  /** Application questions can carry long instructions; the library clips to this. */
  prompt: NonEmptyStringSchema.max(20_000),
});
export type ApplicationDocumentQuestionLineage = z.infer<
  typeof ApplicationDocumentQuestionLineageSchema
>;

export const ApplicationDocumentEvidenceRefSchema = z.object({
  id: NonEmptyStringSchema,
  source: z.enum([
    "profile_summary",
    "experience",
    "project",
    "proof_bank",
    "skill",
    "user_edit",
  ]),
  label: NonEmptyStringSchema.max(240),
  text: NonEmptyStringSchema.max(20_000),
});
export type ApplicationDocumentEvidenceRef = z.infer<
  typeof ApplicationDocumentEvidenceRefSchema
>;

export const ApplicationDocumentRevisionSchema = z.object({
  id: NonEmptyStringSchema,
  revision: z.number().int().positive(),
  kind: ApplicationDocumentKindSchema,
  status: ApplicationDocumentStatusSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  job: ApplicationDocumentJobLineageSchema,
  question: ApplicationDocumentQuestionLineageSchema.nullable().default(null),
  content: NonEmptyStringSchema.max(12_000),
  evidence: z.array(ApplicationDocumentEvidenceRefSchema).min(1).max(8),
  evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  authorship: z
    .enum(["system_grounded", "user_edited"])
    .default("system_grounded"),
  requiresGroundingReview: z.boolean().default(false),
  reviewReason: NonEmptyStringSchema.max(2_000).nullable().default(null),
  approvedAt: IsoDateTimeSchema.nullable().default(null),
  outputAsset: CandidateAssetSchema.nullable().default(null),
  lastExportedAt: IsoDateTimeSchema.nullable().default(null),
});
export type ApplicationDocumentRevision = z.infer<
  typeof ApplicationDocumentRevisionSchema
>;

const ApplicationDocumentQuestionTargetSchema = z
  .object({
    runId: NonEmptyStringSchema,
    questionId: NonEmptyStringSchema,
  })
  .strict();

export const ProposeApplicationDocumentInputSchema = z
  .object({
    kind: ApplicationDocumentKindSchema,
    jobId: NonEmptyStringSchema,
    applicationRecordId: NonEmptyStringSchema,
    question: ApplicationDocumentQuestionTargetSchema.nullable().default(null),
    documentId: NonEmptyStringSchema.optional(),
    expectedRevision: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.documentId === undefined) !== (value.expectedRevision === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expectedRevision"],
        message: "Revising a document requires its ID and expected revision.",
      });
    }
  });
export type ProposeApplicationDocumentInput = z.infer<
  typeof ProposeApplicationDocumentInputSchema
>;

export const ApproveApplicationDocumentInputSchema = z
  .object({
    documentId: NonEmptyStringSchema,
    expectedRevision: z.number().int().positive(),
  })
  .strict();
export type ApproveApplicationDocumentInput = z.infer<
  typeof ApproveApplicationDocumentInputSchema
>;

export const EditApplicationDocumentInputSchema = z
  .object({
    documentId: NonEmptyStringSchema,
    expectedRevision: z.number().int().positive(),
    content: z
      .string()
      .trim()
      .min(1, "Document content cannot be empty.")
      .max(12_000, "Document content cannot exceed 12,000 characters."),
  })
  .strict();
export type EditApplicationDocumentInput = z.infer<
  typeof EditApplicationDocumentInputSchema
>;

export const ExportApplicationDocumentInputSchema = z
  .object({
    documentId: NonEmptyStringSchema,
    expectedRevision: z.number().int().positive(),
  })
  .strict();
export type ExportApplicationDocumentInput = z.infer<
  typeof ExportApplicationDocumentInputSchema
>;

export const ListApplicationDocumentsInputSchema = z
  .object({
    jobId: NonEmptyStringSchema,
    applicationRecordId: NonEmptyStringSchema,
  })
  .strict();
export type ListApplicationDocumentsInput = z.infer<
  typeof ListApplicationDocumentsInputSchema
>;

export const ApplicationDocumentListResultSchema = z.object({
  documents: z.array(ApplicationDocumentRevisionSchema),
  /** The latest approved revision behind each newer proposed revision. */
  approvedRevisions: z.array(ApplicationDocumentRevisionSchema).default([]),
});
export type ApplicationDocumentListResult = z.infer<
  typeof ApplicationDocumentListResultSchema
>;

export const ApplicationDocumentExportResultSchema = z.discriminatedUnion(
  "status",
  [
    z.object({ status: z.literal("cancelled") }),
    z.object({
      status: z.literal("exported"),
      document: ApplicationDocumentRevisionSchema,
      fileName: NonEmptyStringSchema,
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      byteSize: z.number().int().positive(),
    }),
  ],
);
export type ApplicationDocumentExportResult = z.infer<
  typeof ApplicationDocumentExportResultSchema
>;

/**
 * The job's own cover letter, read, written or saved in Shortlisted before
 * Apply runs. It is the letter Apply puts on the form for this job unless the
 * application has its own later edit; only with neither does Apply write one.
 */
export const JobCoverLetterSchema = z
  .object({
    text: NonEmptyStringSchema.max(12_000),
    savedAt: IsoDateTimeSchema,
    /** `system_grounded`: Job Finder's draft. `user_edited`: the person's words. */
    authorship: z.enum(["system_grounded", "user_edited"]),
    revision: z.number().int().positive(),
  })
  .strict();
export type JobCoverLetter = z.infer<typeof JobCoverLetterSchema>;

const JobCoverLetterTargetSchema = z
  .object({ jobId: z.number().int().positive() })
  .strict();

export const GetJobCoverLetterInputSchema = JobCoverLetterTargetSchema;
export type GetJobCoverLetterInput = z.infer<
  typeof GetJobCoverLetterInputSchema
>;
/** Null until a letter is written or saved for the job. */
export const JobCoverLetterStateSchema = JobCoverLetterSchema.nullable();
export type JobCoverLetterState = z.infer<typeof JobCoverLetterStateSchema>;

export const SaveJobCoverLetterInputSchema = JobCoverLetterTargetSchema.extend({
  text: z
    .string()
    .trim()
    .min(1, "The letter cannot be empty.")
    .max(12_000, "The letter cannot exceed 12,000 characters."),
}).strict();
export type SaveJobCoverLetterInput = z.infer<
  typeof SaveJobCoverLetterInputSchema
>;
export const SaveJobCoverLetterResultSchema = z.discriminatedUnion("saved", [
  z.object({ saved: z.literal(true), letter: JobCoverLetterSchema }).strict(),
  z
    .object({
      saved: z.literal(false),
      /** Why nothing was saved, in words for the person. */
      reason: NonEmptyStringSchema,
    })
    .strict(),
]);
export type SaveJobCoverLetterResult = z.infer<
  typeof SaveJobCoverLetterResultSchema
>;

export const DraftJobCoverLetterInputSchema = JobCoverLetterTargetSchema;
export type DraftJobCoverLetterInput = z.infer<
  typeof DraftJobCoverLetterInputSchema
>;
export const DraftJobCoverLetterResultSchema = z.discriminatedUnion("drafted", [
  z.object({ drafted: z.literal(true), letter: JobCoverLetterSchema }).strict(),
  z
    .object({
      drafted: z.literal(false),
      /** Why no letter was written, in words for the person. */
      reason: NonEmptyStringSchema,
    })
    .strict(),
]);
export type DraftJobCoverLetterResult = z.infer<
  typeof DraftJobCoverLetterResultSchema
>;

/** Names for the original resume and its byte-identical Markdown text copy. */
export function resumeFormFileNames(fileName: string): readonly string[] {
  return /\.md$/iu.test(fileName)
    ? [fileName, fileName.replace(/\.md$/iu, ".txt")]
    : [fileName];
}
