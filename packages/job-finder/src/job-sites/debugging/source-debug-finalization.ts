import type {
  SourceDebugRunState,
  SourceDebugRoute,
  SourceDebugTarget,
} from "./source-debug-run-state";
import {
  type SourceDebugWorkerAttempt,
  type SourceDebugProgressEvent,
  SourceDebugRunRecordSchema,
  SourceInstructionVerificationSchema,
  type SourceInstructionArtifact,
} from "@nestor/contracts";
import { buildSourceDebugRunTimingSummary } from "./source-debug-timing";
import { buildSourceInstructionVersionInfo } from "../instructions/source-instruction-versions";
import { synthesizeSourceInstructionArtifact } from "../instructions/workspace-source-instruction-synthesis";

export function failedReplayRun(
  state: SourceDebugRunState,
  agentUnavailable: boolean,
  replayAttempt: SourceDebugWorkerAttempt | undefined,
  progressEvents: SourceDebugProgressEvent[],
) {
  const completedAt = new Date().toISOString();
  state.run = SourceDebugRunRecordSchema.parse({
    ...state.run,
    state: "failed",
    updatedAt: completedAt,
    completedAt,
    activePhase: null,
    finalSummary: agentUnavailable
      ? "The agent service was unavailable. Retry this site check when the service is available."
      : (replayAttempt?.blockerSummary ?? "Replay verification could not run."),
    timing: buildSourceDebugRunTimingSummary({
      events: progressEvents,
      run: state.run,
      completedAt,
      browserSetupMs: state.browserSetupMs,
      finalReviewMs: null,
      finalizationMs: state.finalizationMs,
    }),
  });
}

export function prepareFinalSourceInstruction(
  state: SourceDebugRunState,
  route: SourceDebugRoute,
  attempts: SourceDebugWorkerAttempt[],
  replayAttempt: SourceDebugWorkerAttempt | undefined,
) {
  const {
    normalizedTarget,
    adapterKind,
    reviewInstructionArtifact,
    preservedRouteHintArtifact,
  } = route;
  const replayPassed = replayAttempt?.outcome === "succeeded";
  const replayFailed =
    !state.finishedEarlyAfterUsefulDraft &&
    (!replayAttempt || replayAttempt.outcome === "exhausted_no_progress");
  const verification = SourceInstructionVerificationSchema.parse({
    id: `source_instruction_verification_${state.run.id}`,
    replayRunId: state.run.id,
    verifiedAt: new Date().toISOString(),
    outcome: replayPassed ? "passed" : "failed",
    proofSummary: replayAttempt?.resultSummary ?? null,
    reason: replayPassed
      ? null
      : (replayAttempt?.blockerSummary ??
        replayAttempt?.completionReason ??
        "Source check did not verify a reusable browser path."),
    versionInfo: buildSourceInstructionVersionInfo(adapterKind),
  });

  const finalizedInstruction = synthesizeSourceInstructionArtifact({
    target: normalizedTarget,
    run: state.run,
    attempts,
    adapterKind,
    verification,
    currentArtifact:
      reviewInstructionArtifact ??
      state.synthesizedInstruction ??
      preservedRouteHintArtifact,
    missingProviderApiUrl: state.providerApiFailure?.missingApiUrl,
  });
  // A finished first check can leave guidance for review. An unverified
  // replacement must never displace the guidance already used for this site.
  const instructionToPersist =
    normalizedTarget.validatedInstructionId &&
    finalizedInstruction.status !== "validated"
      ? null
      : finalizedInstruction;
  const successfulAttemptCount = attempts.filter(
    (attempt) => attempt.outcome === "succeeded",
  ).length;

  return {
    replayPassed,
    replayFailed,
    verification,
    instructionToPersist,
    successfulAttemptCount,
  };
}

export function finalSourceMetadata(
  currentTarget: SourceDebugTarget,
  state: SourceDebugRunState,
  input: {
    instructionToPersist: SourceInstructionArtifact | null;
    replayPassed: boolean;
    verification: SourceInstructionArtifact["verification"] & {};
  },
) {
  const { instructionToPersist, replayPassed, verification } = input;
  return {
    ...currentTarget,
    ...(instructionToPersist
      ? {
          instructionStatus: instructionToPersist.status,
          draftInstructionId:
            instructionToPersist.status === "validated"
              ? null
              : instructionToPersist.id,
          validatedInstructionId:
            instructionToPersist.status === "validated"
              ? instructionToPersist.id
              : currentTarget.validatedInstructionId,
          lastVerifiedAt: replayPassed
            ? verification.verifiedAt
            : currentTarget.lastVerifiedAt,
        }
      : {}),
    lastDebugRunId: state.run.id,
    staleReason: verification.reason,
  };
}

export function completeSourceDebugRun(
  state: SourceDebugRunState,
  input: {
    finalizationStartedAtMs: number;
    instructionToPersist: SourceInstructionArtifact | null;
    verification: SourceInstructionArtifact["verification"] & {};
  },
  progressEvents: SourceDebugProgressEvent[],
) {
  const { finalizationStartedAtMs, instructionToPersist, verification } = input;
  state.finalizationMs = Date.now() - finalizationStartedAtMs;
  const completedAt = new Date().toISOString();
  state.run = SourceDebugRunRecordSchema.parse({
    ...state.run,
    state:
      verification.outcome === "passed"
        ? "completed"
        : state.finishedEarlyAfterUsefulDraft
          ? "completed"
          : "failed",
    updatedAt: completedAt,
    completedAt,
    activePhase: null,
    finalSummary:
      verification.reason ??
      verification.proofSummary ??
      "Source debug workflow completed.",
    instructionArtifactId: instructionToPersist?.id ?? null,
    timing: buildSourceDebugRunTimingSummary({
      events: progressEvents,
      run: state.run,
      completedAt,
      browserSetupMs: state.browserSetupMs,
      finalReviewMs: null,
      finalizationMs: state.finalizationMs,
    }),
  });
}
