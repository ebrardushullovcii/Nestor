import type {
  ResumeImportRun,
  ResumeImportFieldCandidate,
  AiProviderKind,
  CandidateProfile,
  JobSearchPreferences,
  ResumeDocumentBundle,
  ResumeImportVisionArtifact,
  ResumeImportTextStageTiming,
} from "@nestor/contracts";
import type {
  ResumeImportExtractionStage,
  ResumeImportStageExtractionResult,
  ResumeVisionExtractionResult,
} from "@nestor/ai-providers";
import type { buildResumeAnalysisCacheIdentity } from "./resume-analysis-cache";

type ResumeImportTrigger = ResumeImportRun["trigger"];

export type ResumeImportMeasuredStageOutcome = {
  outcome: ResumeImportStageExtractionOutcome;
  durationMs: number;
};

export type ResumeImportBranchResult =
  | {
      ok: true;
      literalCandidates: ResumeImportFieldCandidate[];
      stageCandidates: ResumeImportFieldCandidate[];
      deferredSharedMemoryPromise: Promise<ResumeImportMeasuredStageOutcome> | null;
      providerKind: Extract<
        AiProviderKind,
        "deterministic" | "openai_compatible"
      > | null;
      providerLabel: string | null;
      warnings: string[];
    }
  | {
      ok: false;
      message: string;
    };

export type ResumeImportStageExtractionOutcome =
  | {
      ok: true;
      stage: ResumeImportExtractionStage;
      result: ResumeImportStageExtractionResult;
    }
  | {
      ok: false;
      stage: ResumeImportExtractionStage;
      message: string;
      diagnostic: string;
    };

export type ResumeVisionBranchResult =
  | {
      ok: true;
      result: ResumeVisionExtractionResult;
    }
  | {
      ok: false;
      skipped?: true;
      message: string;
    };

export type ResumeVisionBranchDeferredResult = {
  ok: false;
  deferred: true;
  message: string;
};

export type ResumeVisionBranchResolution =
  | ResumeVisionBranchResult
  | ResumeVisionBranchDeferredResult;

export type ResumeImportWorkflowInput = {
  signal?: AbortSignal;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  documentBundle: ResumeDocumentBundle;
  trigger: ResumeImportTrigger;
  expectedProfileRevision: number;
  importWarnings?: readonly string[];
  visionArtifact?: ResumeImportVisionArtifact | null;
};

export type ResumeImportWorkflowResult = {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  run: ResumeImportRun;
  candidates: ResumeImportFieldCandidate[];
};

export type ImportTiming = {
  textBranchMs: number;
  textStageTimings: ResumeImportTextStageTiming[];
};

export type ImportRunState = {
  run: ResumeImportRun;
};

export type ImportDocument = {
  runId: string;
  now: string;
  bundle: ResumeDocumentBundle;
};

export type ImportSource = ImportDocument & {
  relevantImportWarnings: readonly string[];
  analysisCacheIdentity: ReturnType<
    typeof buildResumeAnalysisCacheIdentity
  > | null;
  visionNeeded: boolean;
};

export type FreshResumeReading = {
  result: ImportResult;
  expectedProfileRevision: number;
  state: ImportRunState;
  timing: ImportTiming;
  literalExtractionMs: number;
  workflowStartedAtMs: number;
  supersededBaseResume: CandidateProfile["baseResume"] | null;
  priorSourceCandidates: readonly ResumeImportFieldCandidate[];
};

export type FreshResumeRun = {
  input: ResumeImportWorkflowInput;
  source: ImportSource;
};

export type FreshReconciliation = {
  reconciliationMs: number;
  finalizationStartedAtMs: number;
  analysisWarnings: string[];
  reconciledCandidates: ResumeImportFieldCandidate[];
  pending: {
    textBranch: ResumeImportBranchResult;
    visionBranch: ResumeVisionBranchResolution;
    canRunVision: boolean;
    observedVisionBranch: {
      promise: Promise<ResumeVisionBranchResult>;
      getSnapshot: () => PromiseSnapshot<ResumeVisionBranchResult>;
    };
    provisionalCandidates: ResumeImportFieldCandidate[];
    visionTimeoutMs: number | null;
  };
};

export type PromiseSnapshot<T> =
  | {
      settled: false;
    }
  | {
      settled: true;
      value: T;
    };

export type ImportResult = {
  resolve: (result: ResumeImportWorkflowResult) => void;
  reject: (error: unknown) => void;
};
