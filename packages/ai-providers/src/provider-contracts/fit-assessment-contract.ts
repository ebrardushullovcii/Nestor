import {
  JobRequirementAssessmentSchema,
  NonEmptyStringSchema,
  type CandidateProfile,
  type FitRecommendation,
  FitRecommendationSchema,
  type JobPosting,
  MatchLocationReachSchema,
  type MatchLocationReach,
  PreferenceAlignmentStateSchema,
  type PreferenceAlignmentState,
  RoleSuitabilityStateSchema,
  type RoleSuitabilityState,
  type JobSearchPreferences,
  type SavedFitAnswer,
} from "@nestor/contracts";
import { z } from "zod";

export const JobFitAssessmentSchema = z.object({
  requirements: z.array(JobRequirementAssessmentSchema).max(40).optional(),
  score: z.number().int().min(0).max(100),
  reasons: z.array(NonEmptyStringSchema).default([]),
  gaps: z.array(NonEmptyStringSchema).default([]),
  // The model's verdict on the same terms as a search's batch judging. Older
  // replies and fakes without a recommendation remain review-only.
  recommendation: FitRecommendationSchema.optional().catch(undefined),
  role: RoleSuitabilityStateSchema.optional().catch(undefined),
  roleExplanation: NonEmptyStringSchema.max(320).optional().catch(undefined),
  preferences: PreferenceAlignmentStateSchema.optional().catch(undefined),
  preferencesExplanation: NonEmptyStringSchema.max(320)
    .optional()
    .catch(undefined),
  locationReach: MatchLocationReachSchema.optional().catch(undefined),
  listingClosed: z.boolean().optional().catch(undefined),
  listingClosedEvidence: NonEmptyStringSchema.max(240)
    .optional()
    .catch(undefined),
});

export type JobFitAssessment = z.infer<typeof JobFitAssessmentSchema>;

export interface AssessJobFitInput {
  savedAnswers?: readonly SavedFitAnswer[];
  signal?: AbortSignal;
  /**
   * A re-read nobody is waiting on (a search refreshing an older full read)
   * runs at the fit-check effort; one the person asked for keeps the main
   * effort.
   */
  background?: boolean;
  assessmentDate?: string;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  job: JobPosting;
}

/** One job's verdict from batch fit judging (ADR 0041). */
export interface JobFitJudgmentResult {
  jobId: string;
  score: number;
  recommendation: FitRecommendation;
  role: RoleSuitabilityState;
  roleExplanation: string | null;
  preferences: PreferenceAlignmentState;
  preferencesExplanation: string | null;
  locationReach: MatchLocationReach;
  reasons: string[];
  gaps: string[];
  /** The main reason for the recommendation, in one sentence. */
  summary?: string | null;
  listingClosed: boolean;
  listingClosedEvidence: string | null;
}

export interface JudgeJobFitsInput {
  savedAnswers?: readonly SavedFitAnswer[];
  signal?: AbortSignal;
  assessmentDate: string;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  /** At most one batch; callers split larger sets. */
  jobs: ReadonlyArray<{ jobId: string; posting: JobPosting }>;
}
