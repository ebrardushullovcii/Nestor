import type { SourceDebugPhasePorts } from "./source-debug-run-state";
import {
  type SourceDebugPhase,
  type SourceDebugWorkerAttempt,
  SourceDebugRunRecordSchema,
} from "@nestor/contracts";
import { buildSourceDebugPhaseSummary } from "./workspace-source-debug-helpers";
import { synthesizeSourceInstructionArtifact } from "../instructions/workspace-source-instruction-synthesis";
import { formatStatusLabel } from "../instructions/source-instruction-filtering";
import { buildSourceDebugRunTimingSummary } from "./source-debug-timing";

export async function afterSourceDebugPhase(
  { ctx, state, route, history, emitProgress }: SourceDebugPhasePorts,
  phase: SourceDebugPhase,
  attempt: SourceDebugWorkerAttempt | null,
) {
  const { normalizedTarget, adapterKind, preservedRouteHintArtifact } = route;
  const { attempts, progressEvents, internalRuntimeFailureAttemptIds } =
    history;
  if (!attempt) {
    return;
  }

  await ctx.repository.upsertSourceDebugAttempt(attempt);
  attempts.push(attempt);
  const phaseSummary = buildSourceDebugPhaseSummary(attempt);

  if (
    attempt.outcome === "blocked_auth" ||
    attempt.outcome === "blocked_manual_step"
  ) {
    emitProgress({
      phase,
      waitReason: "manual_prerequisite",
      message:
        attempt.blockerSummary ??
        `${formatStatusLabel(phase)} is paused until a manual browser step is completed.`,
      currentUrl: normalizedTarget.startingUrl,
    });
    const pausedAt = new Date().toISOString();
    state.run = SourceDebugRunRecordSchema.parse({
      ...state.run,
      state: "paused_manual",
      updatedAt: pausedAt,
      completedAt: pausedAt,
      manualPrerequisiteSummary: attempt.blockerSummary,
      finalSummary: attempt.resultSummary,
      attemptIds: [...state.run.attemptIds, attempt.id],
      phaseSummaries: [...state.run.phaseSummaries, phaseSummary],
      timing: buildSourceDebugRunTimingSummary({
        events: progressEvents,
        run: state.run,
        completedAt: pausedAt,
        browserSetupMs: state.browserSetupMs,
        finalReviewMs: null,
        finalizationMs: state.finalizationMs,
      }),
    });
    await ctx.persistSourceDebugRun(state.run);
    return;
  }

  state.run = SourceDebugRunRecordSchema.parse({
    ...state.run,
    updatedAt: new Date().toISOString(),
    attemptIds: [...state.run.attemptIds, attempt.id],
    phaseSummaries: [...state.run.phaseSummaries, phaseSummary],
  });

  if (attempt.completionMode === "interrupted") {
    await ctx.persistSourceDebugRun(state.run);
    throw new DOMException("Aborted", "AbortError");
  }

  if (
    phase !== "replay_verification" &&
    !internalRuntimeFailureAttemptIds.has(attempt.id)
  ) {
    state.synthesizedInstruction = synthesizeSourceInstructionArtifact({
      target: normalizedTarget,
      run: state.run,
      attempts,
      adapterKind,
      verification: null,
      currentArtifact:
        state.synthesizedInstruction ?? preservedRouteHintArtifact,
      missingProviderApiUrl: state.providerApiFailure?.missingApiUrl,
    });
  }

  await ctx.persistSourceDebugRun(state.run);
}
