import type { ProfileContext } from "../../shared/profile-context";
import type {
  ResumeVisionBranchResult,
  ImportRunState,
} from "../workflow/resume-import-workflow-types";
import {
  type ResumeDocumentBundle,
  type ResumeImportRun,
  type ResumeImportFieldCandidate,
  type CandidateProfile,
  type JobSearchPreferences,
  ResumeImportRunSchema,
} from "@nestor/contracts";
import {
  type ImportEditComparison,
  holdConcurrentImportCandidates,
  hasExplicitUserDecision,
  keepConcurrentImportEdits,
} from "../workflow/resume-import-concurrent-edits";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  removeVisionDeferredWarnings,
  messageFromUnknownError,
  branchStatusForFailure,
} from "../workflow/resume-import-branch-waits";
import {
  modelRolesFor,
  branchStateFromVisionResolution,
} from "../field-evidence/resume-import-model-roles";
import {
  preserveLatestCandidateDecisions,
  readsWithoutModel,
  promoteEducationScalarCandidates,
  withRuleReaderMarkers,
  refreshSuggestions,
} from "../adjudication/resume-import-candidate-preparation";
import {
  toCandidate,
  summarizeCandidateWarnings,
  hasBlockingResumeImportCandidates,
  countResumeImportCandidates,
} from "../adjudication/resume-import-candidate-utils";
import { normalizeSharedMemoryCandidates } from "../resume-import-reconciliation";
import { mergeTextStageTimings } from "./resume-import-text-stages";
import type { maybeAdjudicateResumeImportCandidates } from "../adjudication/resume-import-adjudication";
import { hasReviewableTextVisionConflict } from "../adjudication/resume-import-adjudication";
import { preserveUserCorrectionsForUnchangedSource } from "../workflow/resume-import-unchanged-source";
import { applyResolvedResumeImportCandidatesToWorkspace } from "../applying/resume-import-apply";
import { finalizeResumeImportRunAtRevision } from "../workflow/resume-import-finalization";

/**
 * The deferred visual-scan stage finalizes after the text stage already
 * applied its fields. Losing that later race must never rewrite the applied
 * run as failed; it only means the visual refinements were not applied.
 */
const RESUME_IMPORT_VISION_SUPERSEDED_MESSAGE =
  "Your profile changed while the visual resume scan was finishing. The imported text details stayed applied; visual-scan refinements were not applied automatically.";

export type DeferredVisionInput = {
  ctx: ProfileContext;
  promise: Promise<ResumeVisionBranchResult>;
  bundle: ResumeDocumentBundle;
  run: ResumeImportRun;
  runId: string;
  now: string;
  textCandidates: readonly ResumeImportFieldCandidate[];
  baselineProfile: CandidateProfile;
  baselineSearchPreferences: JobSearchPreferences;
  textStageEdits: ImportEditComparison | null;
  priorSourceCandidates?: readonly ResumeImportFieldCandidate[];
  visionTimeoutMs: number | null;
  /** A stopped import writes nothing more, even from this late branch. */
  signal?: AbortSignal;
};

export type DeferredVisionState = ImportRunState & {
  reconciledCandidates: ResumeImportFieldCandidate[];
  latest: {
    profile: CandidateProfile;
    revision: number;
    searchPreferences: JobSearchPreferences;
  };
};

export async function settleSupersededVision(
  input: DeferredVisionInput,
  state: ImportRunState,
  candidates: readonly ResumeImportFieldCandidate[],
): Promise<void> {
  const { ctx, runId, bundle, run: appliedTextStageRun } = input;
  const { run } = state;
  const supersededRun = ResumeImportRunSchema.parse({
    ...appliedTextStageRun,
    warnings: uniqueStrings([
      ...removeVisionDeferredWarnings(appliedTextStageRun.warnings),
      RESUME_IMPORT_VISION_SUPERSEDED_MESSAGE,
    ]),
    errorMessage: null,
    modelRoles: {
      ...modelRolesFor(run),
      vision: {
        ...modelRolesFor(run).vision,
        status: "skipped",
        completedAt: new Date().toISOString(),
        warning: RESUME_IMPORT_VISION_SUPERSEDED_MESSAGE,
        errorMessage: null,
        candidateCount: 0,
      },
      adjudication: modelRolesFor(appliedTextStageRun).adjudication,
    },
  });
  const fieldCandidates = await preserveLatestCandidateDecisions(
    ctx,
    runId,
    candidates,
  );
  if (input.signal?.aborted) return;
  await ctx.repository.replaceResumeImportRunArtifacts({
    run: supersededRun,
    documentBundles: [bundle],
    fieldCandidates,
  });
}

export function collectDeferredVisionCandidates(
  input: DeferredVisionInput,
  currentCandidates: readonly ResumeImportFieldCandidate[],
  visionBranch: ResumeVisionBranchResult,
) {
  const { ctx, bundle, runId, now, textCandidates } = input;
  const currentTextCandidates = currentCandidates.filter(
    (candidate) =>
      candidate.sourceKind !== "vision_omni" &&
      candidate.sourceKind !== "adjudicator" &&
      (readsWithoutModel(ctx) ||
        candidate.resolutionReason !== "grounded_completeness_suggestion"),
  );
  const preservedTextCandidates =
    currentTextCandidates.length > 0
      ? currentTextCandidates
      : [...textCandidates];
  const visionCandidates = visionBranch.ok
    ? visionBranch.result.candidates.map((candidate, index) =>
        toCandidate({
          documentBundle: bundle,
          runId,
          sourceKind: "vision_omni",
          createdAt: now,
          draft: candidate,
          index: 10_000 + index,
        }),
      )
    : [];
  return promoteEducationScalarCandidates(
    normalizeSharedMemoryCandidates(
      withRuleReaderMarkers(ctx, bundle, [
        ...preservedTextCandidates,
        ...visionCandidates,
      ]),
    ),
  );
}

export function markDeferredVisionSettled(
  input: DeferredVisionInput,
  state: ImportRunState,
  visionBranch: ResumeVisionBranchResult,
  persistedRunBeforeVision: ResumeImportRun | null,
) {
  const { run: appliedTextStageRun, visionTimeoutMs } = input;
  let { run } = state;
  if (persistedRunBeforeVision?.timing) {
    state.run = run = ResumeImportRunSchema.parse({
      ...run,
      timing: {
        ...persistedRunBeforeVision.timing,
        textStages: mergeTextStageTimings(
          run.timing?.textStages,
          persistedRunBeforeVision.timing.textStages,
        ),
      },
    });
  }

  // The text stage already settled this run. The visual scan's progress
  // lives on `modelRoles.vision`; the run keeps its settled status so a
  // snapshot read meanwhile never mistakes it for a text import that was
  // cut off.
  state.run = run = ResumeImportRunSchema.parse({
    ...run,
    status: appliedTextStageRun.status,
    visionProviderKind: visionBranch.ok
      ? visionBranch.result.analysisProviderKind
      : (run.visionProviderKind ?? null),
    visionProviderLabel: visionBranch.ok
      ? visionBranch.result.analysisProviderLabel
      : (run.visionProviderLabel ?? null),
    modelRoles: {
      ...modelRolesFor(run),
      vision: branchStateFromVisionResolution({
        current: modelRolesFor(run).vision,
        visionBranch,
        visionTimeoutMs,
      }),
    },
  });
}

export function markDeferredAdjudicationStarted(
  state: ImportRunState,
  appliedTextStageRun: ResumeImportRun,
  reconciledCandidates: ResumeImportFieldCandidate[],
) {
  const { run } = state;
  const adjudicationStartedAt = new Date().toISOString();
  state.run = ResumeImportRunSchema.parse({
    ...run,
    status: appliedTextStageRun.status,
    modelRoles: {
      ...modelRolesFor(run),
      adjudication: {
        ...modelRolesFor(run).adjudication,
        status: hasReviewableTextVisionConflict(reconciledCandidates)
          ? "running"
          : "skipped",
        startedAt: hasReviewableTextVisionConflict(reconciledCandidates)
          ? adjudicationStartedAt
          : modelRolesFor(run).adjudication.startedAt,
      },
    },
  });
}

export function markDeferredAdjudicationSettled(
  state: ImportRunState,
  visionBranch: ResumeVisionBranchResult,
  adjudicationResult: Awaited<
    ReturnType<typeof maybeAdjudicateResumeImportCandidates>
  >,
  reconciledCandidates: ResumeImportFieldCandidate[],
) {
  const { run } = state;
  const analysisWarnings = uniqueStrings([
    ...removeVisionDeferredWarnings(run.warnings),
    ...(!visionBranch.ok && !("skipped" in visionBranch)
      ? [visionBranch.message]
      : []),
    ...summarizeCandidateWarnings(reconciledCandidates),
  ]);
  const hasBlockingReviewCandidates =
    hasBlockingResumeImportCandidates(reconciledCandidates);

  state.run = ResumeImportRunSchema.parse({
    ...run,
    status: hasBlockingReviewCandidates ? "review_ready" : "applied",
    completedAt: new Date().toISOString(),
    warnings: analysisWarnings,
    candidateCounts: countResumeImportCandidates(reconciledCandidates),
    modelRoles: {
      ...modelRolesFor(run),
      adjudication: {
        ...modelRolesFor(run).adjudication,
        status: adjudicationResult.status,
        completedAt: new Date().toISOString(),
        providerKind: adjudicationResult.providerKind,
        providerLabel: adjudicationResult.providerLabel,
        warning: null,
        errorMessage: adjudicationResult.errorMessage,
        candidateCount: reconciledCandidates.filter(
          (candidate) => candidate.sourceKind === "adjudicator",
        ).length,
      },
    },
  });
  return analysisWarnings;
}

export function finalizeVisionStage(
  input: DeferredVisionInput,
  state: DeferredVisionState,
  analysisWarnings: string[],
) {
  const { ctx, bundle, now } = input;
  const {
    profile: latestProfile,
    searchPreferences: latestSearchPreferences,
    revision: latestProfileRevision,
  } = state.latest;
  const current = {
    profile: latestProfile,
    searchPreferences: latestSearchPreferences,
  };
  const edits: ImportEditComparison[] = [
    {
      before: {
        profile: input.baselineProfile,
        searchPreferences: input.baselineSearchPreferences,
      },
      after: current,
    },
  ];
  if (input.textStageEdits) edits.push(input.textStageEdits);
  const heldCandidates = preserveUserCorrectionsForUnchangedSource({
    candidates: holdConcurrentImportCandidates(
      refreshSuggestions(
        state.run.trigger,
        state.reconciledCandidates,
        input.baselineProfile,
      ),
      edits,
    ),
    priorSourceCandidates: input.priorSourceCandidates ?? [],
    profile: latestProfile,
    now,
  });

  state.reconciledCandidates = heldCandidates;
  state.run = ResumeImportRunSchema.parse({
    ...state.run,
    status: hasBlockingResumeImportCandidates(heldCandidates)
      ? "review_ready"
      : "applied",
    candidateCounts: countResumeImportCandidates(heldCandidates),
  });
  const imported = applyResolvedResumeImportCandidatesToWorkspace({
    ...current,
    candidates: heldCandidates.filter(
      (candidate) => !hasExplicitUserDecision(candidate),
    ),
    analysisProviderKind: state.run.analysisProviderKind,
    analysisProviderLabel: state.run.analysisProviderLabel,
    analysisWarnings,
  });
  const merged = keepConcurrentImportEdits(imported, current, edits);
  return finalizeResumeImportRunAtRevision({
    ctx,
    signal: input.signal,
    expectedProfileRevision: latestProfileRevision,
    profile: merged.profile,
    searchPreferences: merged.searchPreferences,
    run: state.run,
    documentBundles: [bundle],
    fieldCandidates: heldCandidates,
    staleMode: "report_only",
  });
}

export function buildDeferredVisionFailure(
  input: DeferredVisionInput,
  state: ImportRunState,
  error: unknown,
): ResumeImportRun {
  const { visionTimeoutMs, run: appliedTextStageRun } = input;
  const { run } = state;
  const message = messageFromUnknownError(
    error,
    "Deferred resume vision branch failed.",
  );
  return ResumeImportRunSchema.parse({
    ...run,
    // A failed visual scan never takes back what the text stage applied.
    status: appliedTextStageRun.status,
    completedAt: appliedTextStageRun.completedAt,
    modelRoles: {
      ...modelRolesFor(run),
      vision: {
        ...modelRolesFor(run).vision,
        status: branchStatusForFailure(message),
        completedAt: new Date().toISOString(),
        timeoutMs: visionTimeoutMs,
        errorMessage: message,
        warning: message,
      },
    },
    warnings: uniqueStrings([...run.warnings, message]),
  });
}
