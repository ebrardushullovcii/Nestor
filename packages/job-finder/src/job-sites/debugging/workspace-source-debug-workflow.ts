import type { ProfileContext } from "../../shared/profile-context";
import {
  type SourceDebugWorkflowOptions,
  getSourceDebugTarget,
  loadSourceDebugInputs,
  initializeSourceDebug,
  createSourceDebugState,
} from "./source-debug-run-initialization";
import {
  prepareVerifiedProviderResult,
  completeVerifiedProviderRun,
  verifiedProviderMetadata,
} from "../public-feeds/source-debug-provider-result";
import {
  failedReplayRun,
  prepareFinalSourceInstruction,
  completeSourceDebugRun,
  finalSourceMetadata,
} from "./source-debug-finalization";
import {
  describeSourceDebugFailure,
  saveOpenFailureEvidence,
  finishFailedSourceDebugRun,
  saveOpenFailureMetadata,
  rethrowUnexpectedSourceDebugFailure,
} from "./source-debug-failure";
import type {
  SourceDebugTarget,
  SourceDebugRunState,
  SourceDebugPhaseHistory,
  SourceDebugPhasePorts,
} from "./source-debug-run-state";
import { inferSourceIntelligenceFromTarget } from "../instructions/workspace-source-intelligence";
import {
  SourceDebugRunRecordSchema,
  type SourceInstructionArtifact,
  type SourceDebugPhase,
  type SourceDebugWorkerAttempt,
} from "@nestor/contracts";
import { runPublicProviderSourceCheck } from "../public-feeds/workspace-public-provider-source-check";
import { buildSourceInstructionVersionInfo } from "../instructions/source-instruction-versions";
import { runSequentialArtifactOrchestrator } from "../orchestrator";
import { createSourceDebugPhaseHandlers } from "./source-debug-phase-execution";

export async function runSourceDebugWorkflow(
  ctx: ProfileContext,
  targetId: string,
  executionSignal: AbortSignal,
  ...options: [
    reviewInstructionId: SourceDebugWorkflowOptions["reviewInstructionId"],
    onProgress?: SourceDebugWorkflowOptions["onProgress"],
  ]
) {
  const [reviewInstructionId, onProgress] = options;
  const normalizedTarget = getSourceDebugTarget(ctx, targetId);
  const [profile, searchPreferences, instructionArtifacts] =
    await loadSourceDebugInputs(ctx);

  const setup = initializeSourceDebug(normalizedTarget, instructionArtifacts, {
    reviewInstructionId,
    onProgress,
  });
  const { run, runId, progressEvents, route } = setup;

  ctx.activeSourceDebugExecutionIdRef.current = runId;
  await ctx.persistSourceDebugRun(run);

  const { history, state } = createSourceDebugState(setup);

  try {
    await saveActiveSourceDebugRun(ctx, normalizedTarget, state);
    executionSignal.throwIfAborted();
    const provider = inferProviderForSourceCheck(normalizedTarget);

    if (provider?.apiAvailability === "available") {
      prepareProviderReplay(state);
      await ctx.persistSourceDebugRun(state.run);
      const publicProviderCheck = await checkPublicSourceProvider({
        setup,
        state,
        executionSignal,
        provider,
      });

      if (publicProviderCheck && "attempt" in publicProviderCheck) {
        const verified = prepareVerifiedProviderResult({
          publicProviderCheck,
          normalizedTarget,
          provider,
          ...setup,
        });
        await ctx.repository.upsertSourceDebugEvidenceRefs(
          publicProviderCheck.evidenceRefs,
        );
        await ctx.repository.upsertSourceDebugAttempt(verified.attempt);
        executionSignal.throwIfAborted();
        await ctx.repository.upsertSourceInstructionArtifact(
          verified.instruction,
        );
        await saveVerifiedProviderMetadata(
          ctx,
          state,
          normalizedTarget,
          verified.instruction,
        );
        completeVerifiedProviderRun(
          state,
          verified,
          publicProviderCheck,
          progressEvents,
        );
        await ctx.persistSourceDebugRun(state.run);
        return state.run;
      }

      resumeBrowserSourceDebug(
        state,
        setup.sourceDebugPhases,
        publicProviderCheck,
      );
      await ctx.persistSourceDebugRun(state.run);
    }

    await runBrowserSourceDebug(
      ctx,
      { ...setup, history, state },
      executionSignal,
      { profile, searchPreferences },
    );

    executionSignal.throwIfAborted();
    if (state.run.state === "paused_manual") {
      return state.run;
    }

    const { replayAttempt, agentUnavailable } =
      reviewReplayAvailability(history);
    if (
      agentUnavailable ||
      replayAttempt?.completionMode === "runtime_failed"
    ) {
      failedReplayRun(state, agentUnavailable, replayAttempt, progressEvents);
      await ctx.persistSourceDebugRun(state.run);
      await saveFailedReplayMetadata(ctx, normalizedTarget, state);
      return state.run;
    }

    const finalization = prepareFinalSourceInstruction(
      state,
      route,
      history.attempts,
      replayAttempt,
    );
    reportSourceFinalization(setup, finalization.successfulAttemptCount);
    const { instructionToPersist } = finalization;
    executionSignal.throwIfAborted();
    const finalizationStartedAtMs = Date.now();
    if (instructionToPersist)
      await ctx.repository.upsertSourceInstructionArtifact(
        instructionToPersist,
      );
    await saveFinalSourceMetadata(ctx, state, normalizedTarget, finalization);
    completeSourceDebugRun(
      state,
      { ...finalization, finalizationStartedAtMs },
      progressEvents,
    );
    await ctx.persistSourceDebugRun(state.run);
  } catch (error) {
    const failure = describeSourceDebugFailure(
      executionSignal,
      normalizedTarget,
      error,
    );
    if (failure.openFailure)
      await saveOpenFailureEvidence(ctx, state, normalizedTarget, {
        ...failure,
        openFailure: failure.openFailure,
      });
    finishFailedSourceDebugRun(state, failure, progressEvents, error);
    await ctx.persistSourceDebugRun(state.run);
    if (failure.openFailure)
      await saveOpenFailureMetadata(ctx, state, normalizedTarget);
    rethrowUnexpectedSourceDebugFailure(failure, error);
  }

  return state.run;
}

function saveActiveSourceDebugRun(
  ctx: ProfileContext,
  normalizedTarget: SourceDebugTarget,
  state: SourceDebugRunState,
) {
  return ctx.saveJobSiteMetadata(normalizedTarget.id, (currentTarget) => ({
    ...currentTarget,
    lastDebugRunId: state.run.id,
  }));
}

function inferProviderForSourceCheck(normalizedTarget: SourceDebugTarget) {
  const inferredSourceIntelligence = inferSourceIntelligenceFromTarget({
    target: normalizedTarget,
    currentArtifact: null,
  });
  return inferredSourceIntelligence.provider;
}

function prepareProviderReplay(state: SourceDebugRunState) {
  state.run = SourceDebugRunRecordSchema.parse({
    ...state.run,
    phases: ["replay_verification"],
    activePhase: "replay_verification",
    updatedAt: new Date().toISOString(),
  });
}

function checkPublicSourceProvider({
  setup,
  state,
  executionSignal,
  provider,
}: {
  setup: ReturnType<typeof initializeSourceDebug>;
  state: SourceDebugRunState;
  executionSignal: AbortSignal;
  provider: NonNullable<ReturnType<typeof inferProviderForSourceCheck>>;
}) {
  const {
    emitProgress,
    route: { normalizedTarget, adapterKind },
  } = setup;
  emitProgress({
    phase: "replay_verification",
    waitReason: "extracting_jobs",
    message: `Checking the public ${provider.label} provider API for reusable source capabilities.`,
    currentUrl: normalizedTarget.startingUrl,
  });
  return runPublicProviderSourceCheck({
    target: normalizedTarget,
    source: adapterKind,
    runId: state.run.id,
    versionInfo: buildSourceInstructionVersionInfo(adapterKind),
    signal: executionSignal,
  });
}

function saveVerifiedProviderMetadata(
  ctx: ProfileContext,
  state: SourceDebugRunState,
  normalizedTarget: SourceDebugTarget,
  instruction: SourceInstructionArtifact,
) {
  return ctx.saveJobSiteMetadata(
    normalizedTarget.id,
    (currentTarget) =>
      verifiedProviderMetadata(currentTarget, instruction, state.run),
    { health: "healthy", lane: "http" },
  );
}

function resumeBrowserSourceDebug(
  state: SourceDebugRunState,
  sourceDebugPhases: SourceDebugPhase[],
  publicProviderCheck: SourceDebugRunState["providerApiFailure"],
) {
  state.providerApiFailure = publicProviderCheck;
  state.run = SourceDebugRunRecordSchema.parse({
    ...state.run,
    phases: sourceDebugPhases,
    activePhase: sourceDebugPhases[0] ?? null,
    updatedAt: new Date().toISOString(),
  });
}

function runBrowserSourceDebug(
  ctx: ProfileContext,
  setup: Pick<
    ReturnType<typeof initializeSourceDebug>,
    "route" | "emitProgress" | "targetUrl" | "sourceDebugPhases"
  > & { history: SourceDebugPhaseHistory; state: SourceDebugRunState },
  executionSignal: AbortSignal,
  {
    profile,
    searchPreferences,
  }: Pick<SourceDebugPhasePorts, "profile" | "searchPreferences">,
) {
  return runSequentialArtifactOrchestrator<
    SourceDebugPhase,
    SourceDebugWorkerAttempt
  >(
    createSourceDebugPhaseHandlers({
      ctx,
      executionSignal,
      profile,
      searchPreferences,
      ...setup,
    }),
  );
}

function reviewReplayAvailability({
  attempts,
  internalRuntimeFailureAttemptIds,
}: SourceDebugPhaseHistory) {
  const replayAttempt = attempts.findLast(
    (attempt) => attempt.phase === "replay_verification",
  );
  const agentUnavailable = replayAttempt
    ? internalRuntimeFailureAttemptIds.has(replayAttempt.id)
    : attempts.length > 0 &&
      attempts.every((attempt) =>
        internalRuntimeFailureAttemptIds.has(attempt.id),
      );
  return { replayAttempt, agentUnavailable };
}

function saveFailedReplayMetadata(
  ctx: ProfileContext,
  normalizedTarget: SourceDebugTarget,
  state: SourceDebugRunState,
) {
  return ctx.saveJobSiteMetadata(
    normalizedTarget.id,
    (currentTarget) => ({
      ...currentTarget,
      lastDebugRunId: state.run.id,
      staleReason: state.run.finalSummary,
    }),
    { health: "failed" },
  );
}

function reportSourceFinalization(
  {
    emitProgress,
    route: { normalizedTarget },
  }: ReturnType<typeof initializeSourceDebug>,
  successfulAttemptCount: number,
) {
  emitProgress({
    waitReason: "finalizing",
    message: "Saving the final source instructions and verification result.",
    currentUrl: normalizedTarget.startingUrl,
    jobsFound: successfulAttemptCount,
  });
}

function saveFinalSourceMetadata(
  ctx: ProfileContext,
  state: SourceDebugRunState,
  normalizedTarget: SourceDebugTarget,
  result: ReturnType<typeof prepareFinalSourceInstruction>,
) {
  const { replayPassed, replayFailed, instructionToPersist, verification } =
    result;
  return ctx.saveJobSiteMetadata(
    normalizedTarget.id,
    (currentTarget) =>
      finalSourceMetadata(currentTarget, state, {
        instructionToPersist,
        replayPassed,
        verification,
      }),
    {
      ...(replayPassed
        ? { health: "healthy" }
        : replayFailed
          ? { health: "failed" }
          : {}),
      ...(instructionToPersist?.intelligence.collection.preferredMethod ===
      "browser"
        ? { lane: "browser" }
        : {}),
    },
  );
}
