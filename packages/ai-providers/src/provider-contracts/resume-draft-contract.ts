import {
  AssetGenerationReasonSchema,
  ResumeLanguageTranslationSchema,
  type AgentTaskValidationIssue,
  NonEmptyStringSchema,
  TailoredResumeCoverageMetadataSchema,
  type CandidateProfile,
  type JobFinderSettings,
  type JobPosting,
  type JobSearchPreferences,
  type ResumeDraft,
  type ResumeDraftPatch,
  type ResumeRenderDocument,
  type ResumeTemplateDefinition,
  type ResumeValidationIssue,
  ResumeTemplateIdSchema,
  type TailoringMode,
} from "@nestor/contracts";
import { z } from "zod";
import { NullableStringSchema } from "./resume-extraction-contract";

import type { ResumeAssistantConversationTurn } from "./profile-assistant-contract";

export const TailoredResumeGenerationProvenanceSchema = z.object({
  method: z.enum(["ai", "deterministic"]),
  reason: AssetGenerationReasonSchema.nullable().default(null),
  detail: NullableStringSchema,
});

export type TailoredResumeGenerationProvenance = z.infer<
  typeof TailoredResumeGenerationProvenanceSchema
>;

export const ResumeRevisionSchema = z
  .object({
    edits: z
      .array(
        z
          .object({
            fieldId: NonEmptyStringSchema,
            text: NonEmptyStringSchema,
            evidenceRefs: z.array(NonEmptyStringSchema).optional(),
            jobRef: NonEmptyStringSchema.optional(),
            inferred: z.boolean().optional(),
            assumption: NonEmptyStringSchema.nullable().optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const WriterLineSchema = z.object({
  text: NonEmptyStringSchema,
  evidenceRefs: z.array(NonEmptyStringSchema),
  jobRef: NonEmptyStringSchema.nullable(),
  inferred: z.boolean(),
  assumption: NonEmptyStringSchema.nullable().optional(),
});

export const TailoredResumeDraftSchema = z.object({
  revision: ResumeRevisionSchema.optional(),
  headline: NullableStringSchema.optional(),
  headlineSource: WriterLineSchema.optional(),
  summarySource: WriterLineSchema.optional(),
  hiddenProjectIds: z.array(NonEmptyStringSchema).optional(),
  languagePresentation: ResumeLanguageTranslationSchema.optional(),
  recommendedTemplateId: ResumeTemplateIdSchema.nullable().optional(),
  label: NullableStringSchema,
  // A candidate without a saved summary may omit it in a fallback.
  summary: z.string(),
  experienceHighlights: z.array(NonEmptyStringSchema).default([]),
  coreSkills: z.array(NonEmptyStringSchema).default([]),
  coreSkillSources: z.array(WriterLineSchema).optional(),
  targetedKeywords: z.array(NonEmptyStringSchema).default([]),
  experienceEntries: z
    .array(
      z.object({
        summarySource: WriterLineSchema.optional(),
        bulletSources: z.array(WriterLineSchema).optional(),
        title: NullableStringSchema,
        employer: NullableStringSchema,
        location: NullableStringSchema,
        dateRange: NullableStringSchema,
        summary: NullableStringSchema,
        bullets: z.array(NonEmptyStringSchema).default([]),
        bulletSourceAchievementIds: z
          .array(z.array(NonEmptyStringSchema))
          .optional(),
        profileRecordId: NullableStringSchema,
      }),
    )
    .default([]),
  projectEntries: z
    .array(
      z.object({
        summarySource: WriterLineSchema.optional(),
        bulletSources: z.array(WriterLineSchema).optional(),
        outcomeSource: WriterLineSchema.optional(),
        name: NullableStringSchema,
        role: NullableStringSchema,
        summary: NullableStringSchema,
        outcome: NullableStringSchema,
        bullets: z.array(NonEmptyStringSchema).default([]),
        profileRecordId: NullableStringSchema,
      }),
    )
    .default([]),
  educationEntries: z
    .array(
      z.object({
        school: NullableStringSchema,
        degree: NullableStringSchema,
        fieldOfStudy: NullableStringSchema,
        location: NullableStringSchema,
        dateRange: NullableStringSchema,
        summary: NullableStringSchema,
        profileRecordId: NullableStringSchema,
      }),
    )
    .default([]),
  certificationEntries: z
    .array(
      z.object({
        name: NullableStringSchema,
        issuer: NullableStringSchema,
        dateRange: NullableStringSchema,
        profileRecordId: NullableStringSchema,
      }),
    )
    .default([]),
  coverageMetadata: z.array(TailoredResumeCoverageMetadataSchema).default([]),
  additionalSkills: z.array(NonEmptyStringSchema).default([]),
  additionalSkillSources: z.array(WriterLineSchema).optional(),
  languages: z.array(NonEmptyStringSchema).default([]),
  fullText: NonEmptyStringSchema,
  compatibilityScore: z.number().int().min(0).max(100).nullable(),
  generationQuality: z
    .object({
      strategy: z.enum(["deterministic", "evidence_linked"]),
      proposedRewriteCount: z.number().int().min(0),
      acceptedRewriteCount: z.number().int().min(0),
      rejectedRewriteCount: z.number().int().min(0),
      acceptedRewriteCharacters: z.number().int().min(0),
    })
    .optional(),
  /**
   * Structured provenance recorded by the boundary that chose the generation
   * path. Product code must read this instead of string-matching note prose.
   */
  generationProvenance: TailoredResumeGenerationProvenanceSchema.optional(),
  notes: z.array(NonEmptyStringSchema).default([]),
});

export type TailoredResumeDraft = z.infer<typeof TailoredResumeDraftSchema>;

export interface TailorResumeInput {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  settings: JobFinderSettings;
  job: JobPosting;
  resumeText: string | null;
}

/** Invalid writer output can be repaired; provider and local execution failures cannot. */
export class ResumeProposalValidationError extends Error {
  override readonly name = "ResumeProposalValidationError";

  constructor(
    message: string,
    readonly issues: readonly AgentTaskValidationIssue[],
    readonly languageFields?: readonly { id: string; text: string }[],
  ) {
    super(message);
  }
}

export interface CreateResumeDraftInput extends TailorResumeInput {
  /** Prior visible wording for a candidate-directed revision, never profile evidence. */
  currentResume?: Pick<ResumeRenderDocument, "headline" | "sections"> & {
    editableFieldIds: string[];
  };
  /** The headline that the assembled resume will display, separate from the posting title. */
  resumeHeadline?: string | null;
  /** Workspace replacement/shutdown cancels obsolete writers; ordinary batch Stop does not. */
  signal?: AbortSignal;
  /** Skip waiting for a background sibling to warm the shared prompt prefix (e.g. explicit manual rewrites). */
  bypassPrefixWarm?: boolean;
  availableTemplates?: readonly ResumeTemplateDefinition[];
  selectedTemplateId?: string | null;
  templateSelectionLocked?: boolean;
  /** Null asks the writer to follow the actual listing language. */
  language?: string | null;
  languageFields?: Array<{ id: string; text: string }>;
  /** Profile-only language targets used as the opening cache prefix. */
  profileLanguageFields?: Array<{ id: string; text: string }>;
  /** Pages the person's resume should fit on; the writer decides what to show. */
  targetPageCount?: number;
  /** The opening render document, used to count retained text and layout blocks. */
  layoutSource?: ResumeRenderDocument;
  renderPreview?: (input: {
    draft: TailoredResumeDraft;
    templateId: string;
    signal?: AbortSignal;
  }) => Promise<{
    templateId: string;
    pageCount: number | null;
    /** How full the last page is, 0 to 1, when the renderer measured it. */
    lastPageFillRatio?: number | null;
    /** Lines of text on the last page, when the renderer measured them. */
    lastPageLineCount?: number | null;
    /** Pages the person's resume should fit on; the writer aims for it. */
    targetPageCount?: number;
    warnings: readonly string[];
    fileName: string | null;
    requiredModelRepairs?: readonly ResumeValidationIssue[];
    personConfirmationCount?: number;
    languageFields?: Array<{ id: string; text: string }>;
  }>;
  evidence?: {
    summary: readonly string[];
    candidateSummary: readonly string[];
    experience: readonly string[];
    skills: readonly string[];
    keywords: readonly string[];
  };
  researchContext?: {
    companyNotes: readonly string[];
    domainVocabulary: readonly string[];
    priorityThemes: readonly string[];
  };
}

/**
 * The approval gate's verdict on a proposed set of changes, from the same
 * classifier that later decides whether the resume can be approved.
 */
export interface ResumeProposalCheckFinding {
  patchId: string | null;
  sectionId: string | null;
  entryId: string | null;
  bulletId: string | null;
  flaggedText: string | null;
  message: string;
  /**
   * `needs_confirmation`: a stretch past the saved evidence the person keeps
   * or removes under Lines to confirm after accepting. `unsupported`: the
   * saved evidence does not back the wording, so it blocks approval until the
   * person rewrites it or approves it as accurate.
   */
  kind: "needs_confirmation" | "unsupported";
}

export interface ResumeProposalCheckResult {
  /** A change that cannot be applied at all; nothing else was checked. */
  applyError: string | null;
  findings: readonly ResumeProposalCheckFinding[];
  /**
   * Changes that leave no visible trace once the resume is saved: the save
   * cleanup removes them (a skill that is neither in the saved profile nor in
   * the listing) or they change nothing.
   */
  droppedOnSave?: readonly { patchId: string; message: string }[];
}

export interface ReviseResumeDraftInput {
  signal?: AbortSignal;
  draft: ResumeDraft;
  job: JobPosting;
  request: string;
  validationIssues?: readonly string[];
  /**
   * The last few turns of this job's Assistant thread, oldest first, not
   * counting `request`.
   */
  recentConversation?: readonly ResumeAssistantConversationTurn[];
  /**
   * Lines already on the draft that wait for the person's Keep or Remove
   * under Lines to confirm. Without them the Assistant told the person a
   * line on that list had "nothing to flag".
   */
  linesToConfirm?: readonly {
    text: string;
    sectionId: string;
    entryId: string | null;
    bulletId: string | null;
  }[];
  /**
   * Runs the approval gate over the draft that accepting these changes would
   * produce, so the agent can repair its proposal before it finishes.
   */
  checkProposal?: (
    patches: readonly ResumeDraftPatch[],
  ) => ResumeProposalCheckResult | Promise<ResumeProposalCheckResult>;
  /** Pages the current draft renders to, when known. */
  currentPageCount?: number | null;
  /**
   * Renders the draft these changes would produce to the application PDF and
   * returns its page count, so a request like "fit it on one page" can be
   * checked instead of guessed.
   */
  measurePages?: (
    patches: readonly ResumeDraftPatch[],
  ) => Promise<{ pageCount: number | null; targetPageCount: number }>;
  /** Templates the person can switch to in the studio, for plain answers. */
  availableTemplates?: readonly {
    id: string;
    label: string;
    density: "comfortable" | "balanced" | "compact";
  }[];
  /**
   * The job's effective tailoring strength when known. Model-backed review
   * and section-regeneration passes route through the aggressive model for
   * aggressive drafts so the whole lifecycle stays on one provider; when
   * absent the primary provider is used.
   */
  tailoringStrength?: TailoringMode | null;
  researchContext?: {
    companyNotes: readonly string[];
    domainVocabulary: readonly string[];
    priorityThemes: readonly string[];
  };
}
