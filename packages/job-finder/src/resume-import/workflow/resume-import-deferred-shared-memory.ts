import {
  type ResumeImportRun,
  type ResumeImportTextStageTiming,
  ResumeImportRunSchema,
  type ResumeDocumentBundle,
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeImportFieldCandidate,
  CandidateProfileSchema,
} from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  mergeTextStageTimings,
  toTextStageTiming,
} from "../reading/resume-import-text-stages";
import type { ProfileContext } from "../../shared/profile-context";
import type { ResumeImportMeasuredStageOutcome } from "./resume-import-workflow-types";
import { waitForImport } from "./resume-import-branch-waits";
import {
  readPersistedRunById,
  isSameStoredResumeDocument,
  holdChangedImportPreferences,
  finalizeResumeImportRunAtRevision,
} from "./resume-import-finalization";
import {
  toCandidate,
  summarizeCandidateWarnings,
  hasBlockingResumeImportCandidates,
  countResumeImportCandidates,
} from "../adjudication/resume-import-candidate-utils";
import {
  normalizeSharedMemoryCandidates,
  reconcileCandidates,
  promoteGroundedSharedMemoryCandidates,
} from "../resume-import-reconciliation";
import {
  readsWithoutModel,
  refreshSuggestions,
} from "../adjudication/resume-import-candidate-preparation";
import { preserveUserCorrectionsForUnchangedSource } from "./resume-import-unchanged-source";
import { applyResolvedResumeImportCandidatesToWorkspace } from "../applying/resume-import-apply";
import { describeResumeImportStageFallback } from "../reading/resume-import-stage-fallback";

function withSharedMemoryTiming(
  targetRun: ResumeImportRun,
  stageTiming: ResumeImportTextStageTiming,
  extraWarnings: readonly string[],
): ResumeImportRun {
  const existingTiming = targetRun.timing;
  return ResumeImportRunSchema.parse({
    ...targetRun,
    warnings: uniqueStrings([...targetRun.warnings, ...extraWarnings]),
    ...(existingTiming
      ? {
          timing: {
            ...existingTiming,
            textStages: mergeTextStageTimings(existingTiming.textStages, [
              stageTiming,
            ]),
          },
        }
      : {}),
  });
}

type DeferredSharedMemoryInput = {
  ctx: ProfileContext;
  promise: Promise<ResumeImportMeasuredStageOutcome>;
  bundle: ResumeDocumentBundle;
  run: ResumeImportRun;
  runId: string;
  now: string;
  baselineProfile: CandidateProfile;
  baselineSearchPreferences: JobSearchPreferences;
  priorSourceCandidates?: readonly ResumeImportFieldCandidate[];
  signal?: AbortSignal;
};

type SharedMemoryReading = {
  persistedRun: ResumeImportRun;
  stageTiming: ResumeImportTextStageTiming;
  rawSharedMemoryCandidates: ResumeImportFieldCandidate[];
  stageFallbackWarnings: string[];
};

async function completeDeferredSharedMemoryStage(
  input: DeferredSharedMemoryInput,
): Promise<void> {
  const { ctx, promise, bundle, runId, now } = input;

  try {
    if (input.signal?.aborted) return;
    const measured = await waitForImport(promise, input.signal);
    if (input.signal?.aborted) return;

    const stageTiming = toTextStageTiming(measured);
    const persistedRun =
      (await readPersistedRunById(ctx, runId, bundle.sourceResumeId)) ??
      input.run;
    if (input.signal?.aborted) return;

    if (!measured.outcome.ok) {
      await ctx.repository.upsertResumeImportRun(
        withSharedMemoryTiming(persistedRun, stageTiming, [
          measured.outcome.diagnostic,
        ]),
      );
      return;
    }

    const { result } = measured.outcome;
    const stageFallbackWarnings = sharedMemoryFallbackWarnings(result);
    const rawSharedMemoryCandidates = result.candidates.map(
      (candidate, index) =>
        toCandidate({
          documentBundle: bundle,
          runId,
          sourceKind: "model_shared_memory",
          createdAt: now,
          draft: candidate,
          index,
        }),
    );

    if (rawSharedMemoryCandidates.length === 0) {
      await ctx.repository.upsertResumeImportRun(
        withSharedMemoryTiming(
          persistedRun,
          stageTiming,
          stageFallbackWarnings,
        ),
      );
      return;
    }

    const reading = {
      persistedRun,
      stageTiming,
      rawSharedMemoryCandidates,
      stageFallbackWarnings,
    };
    const attemptMerge = () => mergeDeferredSharedMemory(input, reading);

    let mergeStatus = await attemptMerge();
    if (mergeStatus === "stale") {
      mergeStatus = await attemptMerge();
    }
    if (mergeStatus === "stale" && !input.signal?.aborted) {
      const latestRun =
        (await readPersistedRunById(ctx, runId, bundle.sourceResumeId)) ??
        persistedRun;
      if (input.signal?.aborted) return;
      await ctx.repository.upsertResumeImportRun(
        withSharedMemoryTiming(latestRun, stageTiming, stageFallbackWarnings),
      );
    }
  } catch (error) {
    if (input.signal?.aborted) return;
    console.error("Deferred resume shared_memory stage failed.", error);
  }
}

async function mergeDeferredSharedMemory(
  input: DeferredSharedMemoryInput,
  reading: SharedMemoryReading,
): Promise<"applied" | "stale" | "skipped"> {
  const { ctx, bundle, runId, now } = input;
  const {
    persistedRun,
    stageTiming,
    rawSharedMemoryCandidates,
    stageFallbackWarnings,
  } = reading;
  if (input.signal?.aborted) return "skipped";
  const latestProfileState = await ctx.repository.getProfileWithRevision();
  const latestProfile = CandidateProfileSchema.parse(
    latestProfileState.profile,
  );
  const latestSearchPreferences = await ctx.repository.getSearchPreferences();
  const currentCandidates =
    await ctx.repository.listResumeImportFieldCandidates({ runId });
  const latestRun =
    (await readPersistedRunById(ctx, runId, bundle.sourceResumeId)) ??
    persistedRun;
  if (input.signal?.aborted) return "skipped";

  if (
    !isSameStoredResumeDocument(
      latestProfile.baseResume,
      input.baselineProfile.baseResume,
    )
  ) {
    await ctx.repository.upsertResumeImportRun(
      withSharedMemoryTiming(latestRun, stageTiming, stageFallbackWarnings),
    );
    return "skipped";
  }

  const normalizedSharedMemory = normalizeSharedMemoryCandidates(
    rawSharedMemoryCandidates,
  );
  const reconciledSharedMemory = reconcileCandidates(
    latestProfile,
    latestSearchPreferences,
    normalizedSharedMemory,
    { bundle, readByModel: !readsWithoutModel(ctx) },
  );
  const sharedMemoryIds = new Set(
    reconciledSharedMemory.map((candidate) => candidate.id),
  );
  const nonSharedMemoryCurrent = currentCandidates.filter(
    (candidate) => candidate.sourceKind !== "model_shared_memory",
  );
  const promotedSharedMemory = promoteGroundedSharedMemoryCandidates([
    ...nonSharedMemoryCurrent,
    ...reconciledSharedMemory,
  ]).filter((candidate) => sharedMemoryIds.has(candidate.id));
  const finalSharedMemory = preserveUserCorrectionsForUnchangedSource({
    candidates: refreshSuggestions(
      latestRun.trigger,
      holdChangedImportPreferences(promotedSharedMemory, {
        originalProfile: input.baselineProfile,
        originalPreferences: input.baselineSearchPreferences,
        latestProfile,
        latestPreferences: latestSearchPreferences,
      }),
      input.baselineProfile,
    ),
    // Basics may have saved contact details, and the person may
    // already have corrected them, before this reading completed.
    priorSourceCandidates: [
      ...nonSharedMemoryCurrent.filter(
        ({ target }) => target.section === "contact",
      ),
      ...(input.priorSourceCandidates ?? []),
    ],
    profile: latestProfile,
    now,
  });
  const mergedCandidates = [...nonSharedMemoryCurrent, ...finalSharedMemory];
  const extraWarnings = uniqueStrings([
    ...stageFallbackWarnings,
    ...summarizeCandidateWarnings(finalSharedMemory),
  ]);
  const updatedRun = ResumeImportRunSchema.parse({
    ...withSharedMemoryTiming(latestRun, stageTiming, extraWarnings),
    status: hasBlockingResumeImportCandidates(mergedCandidates)
      ? "review_ready"
      : latestRun.status,
    candidateCounts: countResumeImportCandidates(mergedCandidates),
  });
  const profileWarnings = uniqueStrings([
    ...latestProfile.baseResume.analysisWarnings,
    ...extraWarnings,
  ]);
  const mergedWorkspace = applyResolvedResumeImportCandidatesToWorkspace({
    profile: latestProfile,
    proofSource: input.baselineProfile,
    searchPreferences: latestSearchPreferences,
    candidates: finalSharedMemory,
    analysisProviderKind: updatedRun.analysisProviderKind,
    analysisProviderLabel: updatedRun.analysisProviderLabel,
    analysisWarnings: profileWarnings,
  });

  const finalization = await finalizeResumeImportRunAtRevision({
    ctx,
    signal: input.signal,
    expectedProfileRevision: latestProfileState.revision,
    profile: mergedWorkspace.profile,
    searchPreferences: mergedWorkspace.searchPreferences,
    run: updatedRun,
    documentBundles: [bundle],
    fieldCandidates: mergedCandidates,
    staleMode: "report_only",
  });
  return finalization.status;
}

export function scheduleDeferredSharedMemoryCompletion(
  input: Parameters<typeof completeDeferredSharedMemoryStage>[0],
): Promise<void> {
  const work = completeDeferredSharedMemoryStage(input)
    .catch((error: unknown) => {
      console.error(
        "Deferred resume shared_memory stage completion failed.",
        error,
      );
    })
    .finally(() => {
      input.ctx.backgroundWork.delete(work);
    });
  input.ctx.backgroundWork.add(work);
  return work;
}

function sharedMemoryFallbackWarnings(
  result: Extract<
    ResumeImportMeasuredStageOutcome["outcome"],
    { ok: true }
  >["result"],
): string[] {
  return result.fallback
    ? [
        describeResumeImportStageFallback({
          stage: "shared_memory",
          kind: result.fallback.kind,
          reason: result.fallback.reason,
        }),
      ]
    : [];
}
