import type { ProfileContext } from "../shared/profile-context";
import type {
  ImportResult,
  ResumeImportWorkflowInput,
  ImportSource,
} from "./resume-import-workflow-types";
import {
  type CandidateProfile,
  type ResumeImportFieldCandidate,
  type JobSearchPreferences,
  ResumeImportRunSchema,
  CandidateProfileSchema,
} from "@nestor/contracts";
import type { findCompatibleResumeAnalysisCacheEntry } from "./resume-analysis-cache";
import { cloneCachedResumeAnalysisArtifacts } from "./resume-analysis-cache";
import { uniqueStrings } from "../shared/shared";
import {
  holdChangedImportPreferences,
  finalizeResumeImportRunAtRevision,
} from "./resume-import-finalization";
import {
  refreshSuggestions,
  readsWithoutModel,
} from "./resume-import-candidate-preparation";
import { completeResumeImport } from "./resume-import-completeness";
import { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
import {
  countResumeImportCandidates,
  hasBlockingResumeImportCandidates,
  summarizeCandidateWarnings,
} from "./resume-import-candidate-utils";
import {
  preserveUserCorrectionsForUnchangedSource,
  markUnchangedSourceCandidatesSettled,
} from "./resume-import-unchanged-source";
import { deriveBaseResumeSourceIdentity } from "./resume-import-common";

export async function replayCachedImport({
  ctx,
  input,
  source,
  workflowStartedAtMs,
  expectedProfileRevision,
  supersededBaseResume,
  preserveEdits,
  cachedAnalysis,
  result,
  priorSourceCandidates,
}: {
  ctx: ProfileContext;
  result: ImportResult;
  input: ResumeImportWorkflowInput;
  source: ImportSource;
  workflowStartedAtMs: number;
  expectedProfileRevision: number;
  supersededBaseResume: CandidateProfile["baseResume"] | null;
  preserveEdits: boolean;
  cachedAnalysis: NonNullable<
    Awaited<ReturnType<typeof findCompatibleResumeAnalysisCacheEntry>>
  >;
  priorSourceCandidates: readonly ResumeImportFieldCandidate[];
}): Promise<void> {
  try {
    const { runId, now, relevantImportWarnings } = source;
    const cachedArtifacts = cloneCachedResumeAnalysisArtifacts({
      entry: cachedAnalysis,
      runId,
      sourceResumeId: input.profile.baseResume.id,
      now,
    });
    const latestPreferences = await ctx.repository.getSearchPreferences();
    let analysisWarnings: string[];
    let merged: {
      profile: CandidateProfile;
      searchPreferences: JobSearchPreferences;
    };
    if (preserveEdits) {
      ({ merged, analysisWarnings } = keepCachedProfile(
        { input, now, relevantImportWarnings, priorSourceCandidates },
        cachedArtifacts,
        cachedAnalysis,
        latestPreferences,
      ));
    } else {
      analysisWarnings = uniqueStrings([
        ...relevantImportWarnings,
        ...cachedAnalysis.run.warnings.filter(
          (warning) =>
            !warning.includes(
              "the resume did not provide enough evidence to suggest",
            ),
        ),
      ]);
      const latestProfile = await ctx.repository.getProfile();
      cachedArtifacts.candidates = holdChangedImportPreferences(
        cachedArtifacts.candidates,
        {
          originalProfile: input.profile,
          originalPreferences: input.searchPreferences,
          latestProfile,
          latestPreferences,
        },
      );
      cachedArtifacts.candidates = refreshSuggestions(
        input.trigger,
        cachedArtifacts.candidates,
        input.profile,
      );
      if (readsWithoutModel(ctx)) {
        const completeness = completeResumeImport({
          profile: input.profile,
          preferences: latestPreferences,
          bundle: cachedArtifacts.bundle,
          candidates: cachedArtifacts.candidates,
        });
        cachedArtifacts.candidates = completeness.candidates;
        analysisWarnings.push(...completeness.warnings);
      } else {
        cachedArtifacts.candidates = cachedArtifacts.candidates.filter(
          (candidate) =>
            candidate.resolutionReason !== "grounded_completeness_suggestion",
        );
      }
      merged = applyResolvedResumeImportCandidatesToWorkspace({
        profile: input.profile,
        searchPreferences: latestPreferences,
        candidates: cachedArtifacts.candidates,
        analysisProviderKind: cachedAnalysis.run.analysisProviderKind,
        analysisProviderLabel: cachedAnalysis.run.analysisProviderLabel,
        analysisWarnings,
      });
    }
    let cachedRun = createCachedRun(
      { input, source, workflowStartedAtMs, analysisWarnings },
      cachedArtifacts,
      cachedAnalysis,
    );
    const finalization = await finalizeResumeImportRunAtRevision({
      ctx,
      signal: input.signal,
      expectedProfileRevision,
      profile: merged.profile,
      searchPreferences: merged.searchPreferences,
      run: cachedRun,
      documentBundles: [cachedArtifacts.bundle],
      fieldCandidates: cachedArtifacts.candidates,
      supersededBaseResume,
    });
    cachedRun = finalization.run;
    cachedRun = ResumeImportRunSchema.parse({
      ...cachedRun,
      timing: {
        ...cachedRun.timing,
        totalMs: Math.max(
          0,
          Math.round(performance.now() - workflowStartedAtMs),
        ),
      },
    });
    try {
      if (!input.signal?.aborted)
        await ctx.repository.upsertResumeImportRun(cachedRun);
    } catch (telemetryError) {
      console.warn(
        "Resume import cache timing could not be persisted after finalization.",
        telemetryError instanceof Error
          ? telemetryError.message
          : "Unknown error",
      );
    }

    result.resolve({
      profile: finalization.profile,
      searchPreferences: finalization.searchPreferences,
      run: cachedRun,
      candidates: finalization.candidates,
    });
  } catch (error) {
    result.reject(error);
  }
}

function keepCachedProfile(
  {
    input,
    now,
    relevantImportWarnings,
    priorSourceCandidates,
  }: {
    input: ResumeImportWorkflowInput;
    now: string;
    relevantImportWarnings: readonly string[];
    priorSourceCandidates: readonly ResumeImportFieldCandidate[];
  },
  cachedArtifacts: ReturnType<typeof cloneCachedResumeAnalysisArtifacts>,
  cachedAnalysis: NonNullable<
    Awaited<ReturnType<typeof findCompatibleResumeAnalysisCacheEntry>>
  >,
  latestPreferences: JobSearchPreferences,
) {
  cachedArtifacts.candidates = preserveUserCorrectionsForUnchangedSource({
    candidates: markUnchangedSourceCandidatesSettled(
      cachedArtifacts.candidates,
      now,
    ),
    priorSourceCandidates,
    profile: input.profile,
    now,
  });
  const analysisWarnings = uniqueStrings([
    ...relevantImportWarnings,
    ...summarizeCandidateWarnings(cachedArtifacts.candidates),
  ]);
  const sourceIdentity = deriveBaseResumeSourceIdentity(
    cachedArtifacts.candidates,
  );
  const merged = {
    profile: CandidateProfileSchema.parse({
      ...input.profile,
      baseResume: {
        ...input.profile.baseResume,
        ...(sourceIdentity ? { sourceIdentity } : {}),
        extractionStatus: "ready",
        lastAnalyzedAt: now,
        analysisProviderKind: cachedAnalysis.run.analysisProviderKind,
        analysisProviderLabel: cachedAnalysis.run.analysisProviderLabel,
        analysisWarnings,
      },
    }),
    searchPreferences: latestPreferences,
  };
  return { merged, analysisWarnings };
}

function createCachedRun(
  {
    input,
    source,
    workflowStartedAtMs,
    analysisWarnings,
  }: {
    input: ResumeImportWorkflowInput;
    source: ImportSource;
    workflowStartedAtMs: number;
    analysisWarnings: string[];
  },
  cachedArtifacts: ReturnType<typeof cloneCachedResumeAnalysisArtifacts>,
  cachedAnalysis: NonNullable<
    Awaited<ReturnType<typeof findCompatibleResumeAnalysisCacheEntry>>
  >,
) {
  const { runId, now, analysisCacheIdentity } = source;
  const candidateCounts = countResumeImportCandidates(
    cachedArtifacts.candidates,
  );
  return ResumeImportRunSchema.parse({
    id: runId,
    sourceResumeId: input.profile.baseResume.id,
    sourceResumeFileName: input.profile.baseResume.fileName,
    trigger: input.trigger,
    status: hasBlockingResumeImportCandidates(cachedArtifacts.candidates)
      ? "review_ready"
      : "applied",
    startedAt: now,
    completedAt: new Date().toISOString(),
    primaryParserKind: cachedArtifacts.bundle.primaryParserKind,
    parserKinds: cachedArtifacts.bundle.parserKinds,
    routeKind: cachedArtifacts.bundle.route?.routeKind ?? null,
    parserManifestVersion:
      cachedArtifacts.bundle.parserManifest?.manifestVersion ?? null,
    qualityScore: cachedArtifacts.bundle.quality?.score ?? null,
    analysisProviderKind: cachedAnalysis.run.analysisProviderKind,
    analysisProviderLabel: cachedAnalysis.run.analysisProviderLabel,
    visionProviderKind: cachedAnalysis.run.visionProviderKind ?? null,
    visionProviderLabel: cachedAnalysis.run.visionProviderLabel ?? null,
    modelRoles: cachedAnalysis.run.modelRoles,
    timing: {
      totalMs: Math.max(0, Math.round(performance.now() - workflowStartedAtMs)),
      textBranchMs: 0,
      literalExtractionMs: 0,
      reconciliationMs: 0,
      finalizationMs: 0,
      textStages: [],
    },
    analysisCacheIdentity,
    analysisCacheHit: true,
    analysisCacheSourceRunId:
      cachedAnalysis.run.analysisCacheSourceRunId ?? cachedAnalysis.run.id,
    warnings: analysisWarnings,
    errorMessage: null,
    candidateCounts,
  });
}
