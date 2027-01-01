import type { ProfileContext } from "../../shared/profile-context";
import type {
  ImportRunState,
  ResumeImportWorkflowInput,
  ImportSource,
  ImportTiming,
  ImportDocument,
} from "../workflow/resume-import-workflow-types";
import {
  type ResumeImportFieldCandidate,
  type JobSearchPreferences,
  type CandidateProfile,
  ResumeImportRunSchema,
  CandidateProfileSchema,
  type ResumeImportRun,
} from "@nestor/contracts";
import {
  holdChangedImportPreferences,
  isSameStoredResumeDocument,
} from "../workflow/resume-import-finalization";
import {
  refreshSuggestions,
  readsWithoutModel,
} from "../adjudication/resume-import-candidate-preparation";
import { completeResumeImport } from "../workflow/resume-import-completeness";
import { preserveUserCorrectionsForUnchangedSource } from "../workflow/resume-import-unchanged-source";
import { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
import {
  countResumeImportCandidates,
  hasBlockingResumeImportCandidates,
} from "../adjudication/resume-import-candidate-utils";
import { deriveResumeTimelineRepairProposals } from "../saved-profile/resume-timeline-repair";
import { resolveResumeIdentity } from "../resume-identity";
import {
  holdConcurrentImportCandidates,
  hasExplicitUserDecision,
  keepConcurrentImportEdits,
  type ImportEditComparison,
} from "../workflow/resume-import-concurrent-edits";

export function prepareTextApplication(
  ctx: ProfileContext,
  state: ImportRunState,
  work: {
    input: ResumeImportWorkflowInput;
    source: ImportSource;
    timing: ImportTiming;
    literalExtractionMs: number;
    reconciliationMs: number;
    priorSourceCandidates: readonly ResumeImportFieldCandidate[];
    reconciledCandidates: ResumeImportFieldCandidate[];
    analysisWarnings: string[];
  },
  latest: {
    latestPreferences: JobSearchPreferences;
    latestProfile: CandidateProfile;
  },
) {
  const { latestPreferences, latestProfile } = latest;
  const {
    input,
    source,
    timing,
    literalExtractionMs,
    reconciliationMs,
    priorSourceCandidates,
    analysisWarnings,
  } = work;
  const { bundle, now, analysisCacheIdentity } = source;
  const { textBranchMs, textStageTimings } = timing;
  let { reconciledCandidates } = work;
  let { run } = state;
  reconciledCandidates = holdChangedImportPreferences(reconciledCandidates, {
    originalProfile: input.profile,
    originalPreferences: input.searchPreferences,
    latestProfile,
    latestPreferences,
  });
  reconciledCandidates = refreshSuggestions(
    input.trigger,
    reconciledCandidates,
    input.profile,
  );
  if (readsWithoutModel(ctx)) {
    const completeness = completeResumeImport({
      profile: input.profile,
      preferences: latestPreferences,
      bundle,
      candidates: reconciledCandidates,
    });
    reconciledCandidates = completeness.candidates;
    analysisWarnings.push(...completeness.warnings);
  }
  if (priorSourceCandidates.length > 0) {
    reconciledCandidates = preserveUserCorrectionsForUnchangedSource({
      candidates: reconciledCandidates,
      priorSourceCandidates,
      profile: input.profile,
      now,
    });
  }
  const merged = applyResolvedResumeImportCandidatesToWorkspace({
    profile: input.profile,
    searchPreferences: latestPreferences,
    candidates: reconciledCandidates,
    analysisProviderKind: run.analysisProviderKind,
    analysisProviderLabel: run.analysisProviderLabel,
    analysisWarnings,
  });
  const candidateCounts = countResumeImportCandidates(reconciledCandidates);
  const hasBlockingReviewCandidates =
    hasBlockingResumeImportCandidates(reconciledCandidates);
  const timelineRepairProposals = deriveResumeTimelineRepairProposals({
    runId: run.id,
    candidates: reconciledCandidates,
    createdAt: new Date().toISOString(),
  });

  state.run = run = ResumeImportRunSchema.parse({
    ...run,
    status: hasBlockingReviewCandidates ? "review_ready" : "applied",
    analysisCacheIdentity,
    completedAt: new Date().toISOString(),
    warnings: analysisWarnings,
    candidateCounts,
    timelineRepairProposals,
    timing: {
      totalMs: null,
      textBranchMs,
      literalExtractionMs,
      reconciliationMs,
      finalizationMs: null,
      textStages: textStageTimings,
    },
  });
  return { merged, reconciledCandidates };
}

export function canRetryTextApplication(
  input: ResumeImportWorkflowInput,
  retryState: Awaited<
    ReturnType<ProfileContext["repository"]["getProfileWithRevision"]>
  > | null,
  retry: {
    status: string;
    supersededBaseResume: CandidateProfile["baseResume"] | null;
    reconciledCandidates: ResumeImportFieldCandidate[];
  },
): retryState is Awaited<
  ReturnType<ProfileContext["repository"]["getProfileWithRevision"]>
> {
  const { status, supersededBaseResume, reconciledCandidates } = retry;
  return Boolean(
    status === "stale" &&
    retryState &&
    (isSameStoredResumeDocument(
      retryState.profile.baseResume,
      input.profile.baseResume,
    ) ||
      (supersededBaseResume !== null &&
        isSameStoredResumeDocument(
          retryState.profile.baseResume,
          supersededBaseResume,
        ))) &&
    // Never retry a resume that names a different person than the profile
    // now shows; that import stays in review, as the hold path decided.
    resolveResumeIdentity(
      CandidateProfileSchema.parse({
        ...retryState.profile,
        baseResume: input.profile.baseResume,
      }),
      reconciledCandidates,
    ).mismatchReasons.length === 0,
  );
}

export function prepareTextRetryApplication(
  state: ImportRunState,
  work: {
    input: ResumeImportWorkflowInput;
    source: ImportDocument;
    priorSourceCandidates: readonly ResumeImportFieldCandidate[];
    analysisWarnings: string[];
  },
  current: {
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
  },
  candidates: ResumeImportFieldCandidate[],
): {
  retryMerged: {
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
  };
  textStageEdits: ImportEditComparison;
  reconciledCandidates: ResumeImportFieldCandidate[];
} {
  const {
    input,
    source: { now },
    priorSourceCandidates,
    analysisWarnings,
  } = work;
  const retryProfile = current.profile;
  let reconciledCandidates = candidates;
  let { run } = state;
  const textStageEdits = { before: input, after: current };
  reconciledCandidates = holdConcurrentImportCandidates(reconciledCandidates, [
    textStageEdits,
  ]);
  reconciledCandidates = refreshSuggestions(
    input.trigger,
    reconciledCandidates,
    input.profile,
  );
  if (priorSourceCandidates.length > 0) {
    reconciledCandidates = preserveUserCorrectionsForUnchangedSource({
      candidates: reconciledCandidates,
      priorSourceCandidates,
      profile: retryProfile,
      now,
    });
  }
  const retryImported = applyResolvedResumeImportCandidatesToWorkspace({
    ...current,
    candidates: reconciledCandidates.filter(
      (candidate) => !hasExplicitUserDecision(candidate),
    ),
    analysisProviderKind: run.analysisProviderKind,
    analysisProviderLabel: run.analysisProviderLabel,
    analysisWarnings,
  });
  const retryMerged = keepConcurrentImportEdits(retryImported, current, [
    textStageEdits,
  ]);
  state.run = run = ResumeImportRunSchema.parse({
    ...run,
    status: hasBlockingResumeImportCandidates(reconciledCandidates)
      ? "review_ready"
      : "applied",
    candidateCounts: countResumeImportCandidates(reconciledCandidates),
  });
  return { retryMerged, textStageEdits, reconciledCandidates };
}

export function measureFinalizedRun(
  run: ResumeImportRun,
  timingBeforeFinalization: NonNullable<ResumeImportRun["timing"]>,
  finalizationStartedAtMs: number,
  workflowStartedAtMs: number,
) {
  const finalizationMs = Math.max(
    0,
    Math.round(performance.now() - finalizationStartedAtMs),
  );
  return ResumeImportRunSchema.parse({
    ...run,
    timing: {
      ...timingBeforeFinalization,
      totalMs: Math.max(0, Math.round(performance.now() - workflowStartedAtMs)),
      finalizationMs,
    },
  });
}
