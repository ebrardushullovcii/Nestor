import {
  type DeferredVisionInput,
  settleSupersededVision,
  type DeferredVisionState,
  collectDeferredVisionCandidates,
  markDeferredVisionSettled,
  markDeferredAdjudicationStarted,
  markDeferredAdjudicationSettled,
  finalizeVisionStage,
  buildDeferredVisionFailure,
} from "../reading/resume-import-deferred-vision-state";
import type { ImportRunState } from "./resume-import-workflow-types";
import { waitForImport } from "./resume-import-branch-waits";
import {
  CandidateProfileSchema,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  isSameStoredResumeDocument,
  readPersistedRunById,
} from "./resume-import-finalization";
import {
  preserveLatestCandidateDecisions,
  preserveCurrentCandidateDecisions,
  readsWithoutModel,
} from "../adjudication/resume-import-candidate-preparation";
import { replaceReadArtifacts } from "../reading/resume-import-read-artifacts";
import { maybeAdjudicateResumeImportCandidates } from "../adjudication/resume-import-adjudication";
import {
  promoteGroundedSharedMemoryCandidates,
  reconcileCandidates,
} from "../resume-import-reconciliation";

async function completeDeferredVisionBranch(
  input: DeferredVisionInput,
): Promise<void> {
  const { ctx, promise, bundle, runId, now } = input;
  // The text stage already finalized this run as applied/review-ready. Keep
  // that persisted truth as the fallback if the visual refinements cannot be
  // applied; the run must never regress to "failed" because of a lost race.
  const appliedTextStageRun = input.run;
  const runState: ImportRunState = { run: input.run };
  try {
    const visionBranch = await waitForImport(promise, input.signal);
    const currentCandidates =
      await ctx.repository.listResumeImportFieldCandidates({ runId });
    // Read the profile together with its current revision: the text stage
    // finalized against an older epoch, and any ordinary profile write since
    // then (setup save, review confirmation, copilot apply) advanced it. The
    // visual scan merges onto this latest profile, so its compare-and-swap
    // must target this revision, not the one the text stage produced.
    const latestProfileState = await ctx.repository.getProfileWithRevision();
    const latestProfile = CandidateProfileSchema.parse(
      latestProfileState.profile,
    );
    if (
      !isSameStoredResumeDocument(
        latestProfile.baseResume,
        input.baselineProfile.baseResume,
      )
    ) {
      await settleSupersededVision(input, runState, currentCandidates);
      return;
    }
    const state: DeferredVisionState = Object.assign(runState, {
      reconciledCandidates: [],
      latest: {
        profile: latestProfile,
        revision: latestProfileState.revision,
        searchPreferences: await ctx.repository.getSearchPreferences(),
      },
    });
    const provisionalCandidates = collectDeferredVisionCandidates(
      input,
      currentCandidates,
      visionBranch,
    );
    const persistedRunBeforeVision = await readPersistedRunById(
      ctx,
      runId,
      bundle.sourceResumeId,
    );
    markDeferredVisionSettled(
      input,
      state,
      visionBranch,
      persistedRunBeforeVision,
    );
    const fieldCandidates = await preserveLatestCandidateDecisions(
      ctx,
      runId,
      provisionalCandidates,
    );
    if (input.signal?.aborted) return;
    await replaceReadArtifacts(ctx, state, bundle, fieldCandidates);
    state.reconciledCandidates = reconcileDeferredVisionCandidates(
      input,
      state,
      provisionalCandidates,
      currentCandidates,
    );
    markDeferredAdjudicationStarted(
      state,
      appliedTextStageRun,
      state.reconciledCandidates,
    );
    state.reconciledCandidates = await preserveLatestCandidateDecisions(
      ctx,
      runId,
      state.reconciledCandidates,
    );
    if (input.signal?.aborted) return;
    await replaceReadArtifacts(ctx, state, bundle, state.reconciledCandidates);
    const adjudicationResult = await maybeAdjudicateResumeImportCandidates(
      ctx,
      {
        profile: state.latest.profile,
        searchPreferences: state.latest.searchPreferences,
        bundle,
        runId,
        now,
        candidates: state.reconciledCandidates,
        signal: input.signal,
      },
    );
    state.reconciledCandidates = reconcileDeferredVisionCandidates(
      input,
      state,
      adjudicationResult.candidates,
      currentCandidates,
    );
    state.reconciledCandidates = await preserveLatestCandidateDecisions(
      ctx,
      runId,
      state.reconciledCandidates,
    );
    const analysisWarnings = markDeferredAdjudicationSettled(
      state,
      visionBranch,
      adjudicationResult,
      state.reconciledCandidates,
    );
    let finalization = await finalizeVisionStage(
      input,
      state,
      analysisWarnings,
    );
    if (finalization.status === "stale") {
      // One bounded retry: a profile write landed during reconciliation.
      // Re-read the current profile, re-reconcile the already adjudicated
      // candidates against it (no further model calls), and try once more.
      const retryProfileState = await ctx.repository.getProfileWithRevision();
      state.latest.profile = CandidateProfileSchema.parse(
        retryProfileState.profile,
      );
      if (
        !isSameStoredResumeDocument(
          state.latest.profile.baseResume,
          input.baselineProfile.baseResume,
        )
      ) {
        await settleSupersededVision(input, state, currentCandidates);
        return;
      }
      state.latest.revision = retryProfileState.revision;
      state.latest.searchPreferences =
        await ctx.repository.getSearchPreferences();
      state.reconciledCandidates = await preserveLatestCandidateDecisions(
        ctx,
        runId,
        reconcileDeferredVisionCandidates(
          input,
          state,
          adjudicationResult.candidates,
          currentCandidates,
        ),
      );
      finalization = await finalizeVisionStage(input, state, analysisWarnings);
    }
    if (finalization.status === "stale")
      await settleSupersededVision(input, state, currentCandidates);
  } catch (error) {
    if (input.signal?.aborted) return;
    const failedRun = buildDeferredVisionFailure(input, runState, error);
    const currentCandidates =
      await ctx.repository.listResumeImportFieldCandidates({ runId });
    if (input.signal?.aborted) return;
    await ctx.repository.replaceResumeImportRunArtifacts({
      run: failedRun,
      documentBundles: [bundle],
      fieldCandidates: currentCandidates,
    });
  }
}

export function scheduleDeferredVisionBranchCompletion(
  input: Parameters<typeof completeDeferredVisionBranch>[0],
): Promise<void> {
  input.ctx.activeResumeVisionRunIds.add(input.runId);
  const work = completeDeferredVisionBranch(input)
    .catch((error: unknown) => {
      console.error("Deferred resume vision branch completion failed.", error);
    })
    .finally(() => {
      input.ctx.activeResumeVisionRunIds.delete(input.runId);
      input.ctx.backgroundWork.delete(work);
    });
  input.ctx.backgroundWork.add(work);
  return work;
}

function reconcileDeferredVisionCandidates(
  { ctx, bundle }: DeferredVisionInput,
  state: DeferredVisionState,
  candidates: readonly ResumeImportFieldCandidate[],
  currentCandidates: readonly ResumeImportFieldCandidate[],
) {
  return preserveCurrentCandidateDecisions(
    promoteGroundedSharedMemoryCandidates(
      reconcileCandidates(
        state.latest.profile,
        state.latest.searchPreferences,
        candidates,
        { bundle, readByModel: !readsWithoutModel(ctx) },
      ),
    ),
    currentCandidates,
  );
}
