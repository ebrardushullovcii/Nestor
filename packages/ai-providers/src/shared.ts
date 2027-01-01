import type {
  BrowserVisualAnalysisInput,
  BrowserVisualObservationSet,
  ResumeCareerFamilyFit,
  ResumeCoverageClassification,
  TailoredResumeCoverageMetadata,
} from "@nestor/contracts";

export type {
  ResumeCareerFamilyFit,
  ResumeCoverageClassification,
  TailoredResumeCoverageMetadata,
};

export type { BrowserVisualAnalysisInput, BrowserVisualObservationSet };

export type { ModelContinuation } from "@nestor/contracts";

export {
  ResumeProfileExtractionSchema,
  type ResumeProfileExtraction,
  type ExtractProfileFromResumeInput,
  type ExtractResumeImportStageTransportInput,
} from "./provider-contracts/resume-extraction-contract";

export {
  TailoredResumeGenerationProvenanceSchema,
  type TailoredResumeGenerationProvenance,
  ResumeRevisionSchema,
  TailoredResumeDraftSchema,
  type TailoredResumeDraft,
  type TailorResumeInput,
  ResumeProposalValidationError,
  type CreateResumeDraftInput,
  type ResumeProposalCheckFinding,
  type ResumeProposalCheckResult,
  type ReviseResumeDraftInput,
} from "./provider-contracts/resume-draft-contract";

export {
  JobFitAssessmentSchema,
  type JobFitAssessment,
  type AssessJobFitInput,
  type JobFitJudgmentResult,
  type JudgeJobFitsInput,
} from "./provider-contracts/fit-assessment-contract";

export {
  OpenAiCompatibleJobFinderAiClientOptionsSchema,
  type ModelTurnUsage,
  type AgentMessage,
  type JobFinderAiClient,
  type ChatWithToolsOptions,
  type ChatWithToolsResult,
  type AgentCapableJobFinderAiClient,
  type OpenAiCompatibleJobFinderAiClientOptions,
  type StringMap,
} from "./provider-contracts/provider-client-contract";

export {
  ResumeAssistantReplySchema,
  type ResumeAssistantReply,
  type ResumeAssistantConversationTurn,
  type ReviseCandidateProfileConversationTurn,
  type ReviseCandidateProfileInput,
  describeProfileAssistantBehavior,
  PROFILE_RESUME_APPROACH_VOCABULARY,
} from "./provider-contracts/profile-assistant-contract";

export {
  type ResumeClaimCheckInput,
  type ResumeClaimCheckResult,
} from "./provider-contracts/resume-claim-contract";

export {
  type ExtractJobsFromPageInput,
  BrowserVisualAnalysisResultSchema,
  type BrowserVisualAnalysisResult,
} from "./provider-contracts/browser-model-contract";
