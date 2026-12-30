import type { ProfileContext } from "../shared/profile-context";
import type {
  FreshResumeRun,
  FreshResumeReading,
  FreshReconciliation,
} from "./resume-import-workflow-types";
import {
  prepareTextApplication,
  canRetryTextApplication,
  prepareTextRetryApplication,
  measureFinalizedRun,
} from "./resume-import-text-application";
import {
  finalizeResumeImportRunAtRevision,
  readSupersededBaseResume,
} from "./resume-import-finalization";
import type { ImportEditComparison } from "./resume-import-concurrent-edits";
import {
  CandidateProfileSchema,
  type ResumeImportRun,
} from "@nestor/contracts";
import {
  preserveLatestCandidateDecisions,
  readsWithoutModel,
} from "./resume-import-candidate-preparation";
import { reconcileCandidates } from "./resume-import-reconciliation";
import { failImport } from "./resume-import-workflow-failure";
import { scheduleRemainingImportReads } from "./resume-import-background-completion";

export async function finalizeFreshResume(
  ctx: ProfileContext,
  { input, source }: FreshResumeRun,
  reading: FreshResumeReading,
  reconciliation: FreshReconciliation,
): Promise<void> {
  const {
    state,
    timing,
    expectedProfileRevision,
    result,
    literalExtractionMs,
    supersededBaseResume,
    priorSourceCandidates,
  } = reading;
  const { reconciliationMs, analysisWarnings } = reconciliation;
  let { reconciledCandidates } = reconciliation;
  const { bundle } = source;

  try {
    const latestPreferences = await ctx.repository.getSearchPreferences();
    const latestProfile = await ctx.repository.getProfile();
    const work = {
      input,
      source,
      timing,
      literalExtractionMs,
      reconciliationMs,
      priorSourceCandidates,
      analysisWarnings,
    };
    const prepared = prepareTextApplication(
      ctx,
      state,
      { ...work, reconciledCandidates },
      { latestPreferences, latestProfile },
    );
    reconciledCandidates = prepared.reconciledCandidates;
    const { merged } = prepared;
    const timingBeforeFinalization = state.run.timing;
    if (!timingBeforeFinalization) {
      throw new Error(
        "Resume import timing summary was not retained before finalization.",
      );
    }

    const atomicallyFinalizedRun = state.run;
    let finalization = await finalizeResumeImportRunAtRevision({
      ctx,
      signal: input.signal,
      expectedProfileRevision,
      profile: merged.profile,
      searchPreferences: merged.searchPreferences,
      run: atomicallyFinalizedRun,
      documentBundles: [bundle],
      fieldCandidates: reconciledCandidates,
      supersededBaseResume,
    });
    const retryState =
      finalization.status === "stale"
        ? await ctx.repository.getProfileWithRevision()
        : null;
    let textStageEdits: ImportEditComparison | null = null;
    if (
      canRetryTextApplication(input, retryState, {
        status: finalization.status,
        supersededBaseResume,
        reconciledCandidates,
      })
    ) {
      // A profile write landed while the model was reading the resume (the
      // setup screen saving, a copilot patch, a warning being cleared). Every
      // extracted detail used to be downgraded to review for that alone, so
      // the person confirmed their whole resume by hand. When the stored
      // resume is still the one this import replaces, re-read the profile,
      // re-reconcile the same candidates against it, and try once more. A
      // newer resume import or a manual resume change keeps the old path.
      const retryProfile = CandidateProfileSchema.parse({
        ...retryState.profile,
        baseResume: input.profile.baseResume,
      });
      const retrySearchPreferences =
        await ctx.repository.getSearchPreferences();
      reconciledCandidates = await preserveLatestCandidateDecisions(
        ctx,
        state.run.id,
        reconcileCandidates(
          retryProfile,
          retrySearchPreferences,
          reconciledCandidates,
          bundle,
          { readByModel: !readsWithoutModel(ctx) },
        ),
      );
      const current = {
        profile: retryProfile,
        searchPreferences: retrySearchPreferences,
      };
      const retried = prepareTextRetryApplication(
        state,
        work,
        current,
        reconciledCandidates,
      );
      textStageEdits = retried.textStageEdits;
      reconciledCandidates = retried.reconciledCandidates;
      const { retryMerged } = retried;
      finalization = await finalizeResumeImportRunAtRevision({
        ctx,
        signal: input.signal,
        expectedProfileRevision: retryState.revision,
        profile: retryMerged.profile,
        searchPreferences: retryMerged.searchPreferences,
        run: state.run,
        documentBundles: [bundle],
        fieldCandidates: reconciledCandidates,
        supersededBaseResume: await readSupersededBaseResume(
          ctx,
          retryState.revision,
        ),
      });
    }

    return completeFreshResume(ctx, { input, source }, reading, {
      reconciliation: { ...reconciliation, reconciledCandidates },
      finalization,
      textStageEdits,
      timingBeforeFinalization,
      atomicallyFinalizedRun,
    });
  } catch (error) {
    return failImport(
      ctx,
      state,
      { input, source, expectedProfileRevision, result },
      error,
    );
  }
}

type FreshCompletion = {
  reconciliation: FreshReconciliation;
  finalization: Awaited<ReturnType<typeof finalizeResumeImportRunAtRevision>>;
  textStageEdits: ImportEditComparison | null;
  timingBeforeFinalization: NonNullable<ResumeImportRun["timing"]>;
  atomicallyFinalizedRun: ResumeImportRun;
};

async function completeFreshResume(
  ctx: ProfileContext,
  { input, source }: FreshResumeRun,
  reading: FreshResumeReading,
  completion: FreshCompletion,
): Promise<void> {
  const {
    state,
    workflowStartedAtMs,
    result,
    priorSourceCandidates,
    expectedProfileRevision,
  } = reading;
  const {
    finalization,
    textStageEdits,
    timingBeforeFinalization,
    atomicallyFinalizedRun,
  } = completion;
  const { reconciledCandidates, finalizationStartedAtMs, pending } =
    completion.reconciliation;
  try {
    if (finalization.status === "stale") {
      // No retry was possible, or it lost again: the run is already persisted
      // as review-ready with every would-be-applied candidate held.
      result.resolve({
        profile: finalization.profile,
        searchPreferences: finalization.searchPreferences,
        run: finalization.run,
        candidates: finalization.candidates,
      });
      return;
    }
    const measuredRun = measureFinalizedRun(
      state.run,
      timingBeforeFinalization,
      finalizationStartedAtMs,
      workflowStartedAtMs,
    );
    try {
      if (!input.signal?.aborted)
        await ctx.repository.upsertResumeImportRun(measuredRun);
      state.run = measuredRun;
    } catch (telemetryError) {
      console.warn(
        "Resume import timing telemetry could not be persisted after finalization.",
        telemetryError instanceof Error
          ? telemetryError.message
          : "Unknown error",
      );
      state.run = atomicallyFinalizedRun;
    }
    scheduleRemainingImportReads(
      ctx,
      { input, source, run: state.run },
      pending,
      { finalization, textStageEdits, priorSourceCandidates },
    );
    result.resolve({
      profile: finalization.profile,
      searchPreferences: finalization.searchPreferences,
      run: state.run,
      candidates: reconciledCandidates,
    });
  } catch (error) {
    return failImport(
      ctx,
      state,
      { input, source, expectedProfileRevision, result },
      error,
    );
  }
}
