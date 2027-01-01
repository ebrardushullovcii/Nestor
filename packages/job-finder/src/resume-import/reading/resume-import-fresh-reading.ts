import type { ProfileContext } from "../../shared/profile-context";
import type {
  ResumeImportWorkflowInput,
  ImportSource,
  FreshResumeReading,
  ResumeVisionBranchResolution,
  ResumeImportWorkflowResult,
} from "../workflow/resume-import-workflow-types";
import {
  throwIfImportStopped,
  waitForImport,
  getVisionBranchWithoutBlockingTextCompletion,
} from "../workflow/resume-import-branch-waits";
import {
  prepareVisionReading,
  startVisionBranch,
} from "./resume-import-vision-reading";
import {
  markReadersRunning,
  replaceReadArtifacts,
  markReadersSettled,
  collectReadCandidates,
} from "./resume-import-read-artifacts";
import { startTextBranch } from "./resume-import-text-reading";
import {
  reconcileReadCandidates,
  requireUsableResume,
  markAdjudicationStarted,
  markAdjudicationSettled,
  collectAnalysisWarnings,
} from "../adjudication/resume-import-workflow-reconciliation";
import { maybeAdjudicateResumeImportCandidates } from "../adjudication/resume-import-adjudication";
import { finalizeFreshResume } from "../workflow/resume-import-fresh-finalization";
import { recordFailedImport } from "../workflow/resume-import-workflow-failure";

export async function readFreshResume(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
  source: ImportSource,
  reading: FreshResumeReading,
): Promise<ResumeImportWorkflowResult> {
  const { state, timing, expectedProfileRevision } = reading;
  const { bundle, runId, now, visionNeeded } = source;
  try {
    throwIfImportStopped(input.signal);
    const textStartedAt = new Date().toISOString();
    const textBranchStartedAtMs = performance.now();
    const vision = prepareVisionReading(
      ctx,
      input,
      visionNeeded,
      textStartedAt,
    );
    const { canRunVision, visionTimeoutMs } = vision;
    markReadersRunning(state, vision, textStartedAt);
    await replaceReadArtifacts(ctx, state, bundle, []);
    throwIfImportStopped(input.signal);
    const textBranchPromise = startTextBranch(ctx, input, source, timing);
    const observedVisionBranch = startVisionBranch(input, bundle, vision);
    const textBranch = await waitForImport(textBranchPromise, input.signal);
    timing.textBranchMs = Math.max(
      0,
      Math.round(performance.now() - textBranchStartedAtMs),
    );
    let visionBranch: ResumeVisionBranchResolution;

    if (textBranch.ok && canRunVision) {
      const visionSnapshot = observedVisionBranch.getSnapshot();
      visionBranch = visionSnapshot.settled
        ? visionSnapshot.value
        : await waitForImport(
            getVisionBranchWithoutBlockingTextCompletion(observedVisionBranch),
            input.signal,
          );
    } else {
      visionBranch = canRunVision
        ? await waitForImport(observedVisionBranch.promise, input.signal)
        : await observedVisionBranch.promise;
    }
    const reconciliationStartedAtMs = performance.now();
    markReadersSettled(state, textBranch, visionBranch, visionTimeoutMs);
    const provisionalCandidates = collectReadCandidates(
      ctx,
      source,
      textBranch,
      visionBranch,
    );
    throwIfImportStopped(input.signal);
    await replaceReadArtifacts(ctx, state, bundle, provisionalCandidates);
    let reconciledCandidates = reconcileReadCandidates(
      ctx,
      input,
      bundle,
      provisionalCandidates,
    );
    requireUsableResume(ctx, { input, source, timing }, reconciledCandidates);
    markAdjudicationStarted(state, reconciledCandidates);
    await replaceReadArtifacts(ctx, state, bundle, reconciledCandidates);
    const adjudicationResult = await maybeAdjudicateResumeImportCandidates(
      ctx,
      {
        profile: input.profile,
        searchPreferences: input.searchPreferences,
        bundle,
        runId,
        now,
        candidates: reconciledCandidates,
        signal: input.signal,
      },
    );
    reconciledCandidates = reconcileReadCandidates(
      ctx,
      input,
      bundle,
      adjudicationResult.candidates,
    );
    markAdjudicationSettled(state, adjudicationResult, reconciledCandidates);
    const analysisWarnings = collectAnalysisWarnings(
      state.run,
      textBranch,
      visionBranch,
      reconciledCandidates,
    );
    const reconciliationMs = Math.max(
      0,
      Math.round(performance.now() - reconciliationStartedAtMs),
    );
    const finalizationStartedAtMs = performance.now();

    return await finalizeFreshResume(ctx, { input, source }, reading, {
      reconciliationMs,
      finalizationStartedAtMs,
      analysisWarnings,
      reconciledCandidates,
      pending: {
        textBranch,
        visionBranch,
        canRunVision,
        observedVisionBranch,
        provisionalCandidates,
        visionTimeoutMs,
      },
    });
  } catch (error) {
    await recordFailedImport(
      ctx,
      state,
      { input, source, expectedProfileRevision },
      error,
    );
    throw error;
  }
}
