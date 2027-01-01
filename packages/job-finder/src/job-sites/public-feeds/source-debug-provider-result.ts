import type { runPublicProviderSourceCheck } from "./workspace-public-provider-source-check";
import {
  type SourceDebugWorkerAttempt,
  type SourceDebugProgressEvent,
  SourceDebugWorkerAttemptSchema,
  SourceInstructionArtifactSchema,
  type SourceInstructionArtifact,
  type SourceDebugRunRecord,
  SourceDebugRunRecordSchema,
} from "@nestor/contracts";
import type {
  SourceDebugTarget,
  SourceDebugProgress,
  SourceDebugRunState,
} from "../debugging/source-debug-run-state";
import type { inferSourceIntelligenceFromTarget } from "../instructions/workspace-source-intelligence";
import {
  buildSourceDebugTimingSummary,
  buildSourceDebugRunTimingSummary,
} from "../debugging/source-debug-timing";
import { buildSourceDebugPhaseSummary } from "../debugging/workspace-source-debug-helpers";

export function prepareVerifiedProviderResult(input: {
  publicProviderCheck: Extract<
    Awaited<ReturnType<typeof runPublicProviderSourceCheck>>,
    { attempt: SourceDebugWorkerAttempt }
  >;
  normalizedTarget: SourceDebugTarget;
  provider: NonNullable<
    ReturnType<typeof inferSourceIntelligenceFromTarget>["provider"]
  >;
  progressEvents: SourceDebugProgressEvent[];
  emitProgress: SourceDebugProgress;
}) {
  const {
    publicProviderCheck,
    normalizedTarget,
    provider,
    progressEvents,
    emitProgress,
  } = input;
  const attempt = SourceDebugWorkerAttemptSchema.parse({
    ...publicProviderCheck.attempt,
    timing: buildSourceDebugTimingSummary(
      progressEvents.filter((event) => event.phase === "replay_verification"),
      publicProviderCheck.attempt.startedAt,
      publicProviderCheck.attempt.completedAt ??
        publicProviderCheck.attempt.startedAt,
    ),
  });
  const phaseSummary = buildSourceDebugPhaseSummary(attempt);
  const instruction = SourceInstructionArtifactSchema.parse({
    ...publicProviderCheck.artifact,
    basedOnAttemptIds: [attempt.id],
  });
  const finalizationStartedAtMs = Date.now();

  emitProgress({
    phase: "replay_verification",
    waitReason: "finalizing",
    message: `Saving verified ${provider.label} provider capabilities.`,
    currentUrl: normalizedTarget.startingUrl,
    jobsFound: publicProviderCheck.jobCount,
  });
  return {
    attempt,
    phaseSummary,
    instruction,
    finalizationStartedAtMs,
  };
}

export function verifiedProviderMetadata(
  currentTarget: SourceDebugTarget,
  instruction: SourceInstructionArtifact,
  run: SourceDebugRunRecord,
): SourceDebugTarget {
  return {
    ...currentTarget,
    instructionStatus:
      instruction.status === "validated"
        ? "validated"
        : currentTarget.validatedInstructionId
          ? "validated"
          : instruction.status,
    draftInstructionId:
      instruction.status === "validated" ? null : instruction.id,
    validatedInstructionId:
      instruction.status === "validated"
        ? instruction.id
        : currentTarget.validatedInstructionId,
    lastDebugRunId: run.id,
    lastVerifiedAt: instruction.verification?.verifiedAt ?? null,
    staleReason: null,
  };
}

export function completeVerifiedProviderRun(
  state: SourceDebugRunState,
  result: {
    finalizationStartedAtMs: number;
    attempt: SourceDebugWorkerAttempt;
    phaseSummary: ReturnType<typeof buildSourceDebugPhaseSummary>;
    instruction: SourceInstructionArtifact;
  },
  publicProviderCheck: Parameters<
    typeof prepareVerifiedProviderResult
  >[0]["publicProviderCheck"],
  progressEvents: SourceDebugProgressEvent[],
) {
  const { finalizationStartedAtMs, attempt, phaseSummary, instruction } =
    result;
  state.finalizationMs = Date.now() - finalizationStartedAtMs;
  const completedAt = new Date().toISOString();
  state.run = SourceDebugRunRecordSchema.parse({
    ...state.run,
    state: "completed",
    updatedAt: completedAt,
    completedAt,
    activePhase: null,
    finalSummary: publicProviderCheck.proofSummary,
    attemptIds: [attempt.id],
    phaseSummaries: [phaseSummary],
    instructionArtifactId: instruction.id,
    timing: buildSourceDebugRunTimingSummary({
      events: progressEvents,
      run: state.run,
      completedAt,
      browserSetupMs: null,
      finalReviewMs: null,
      finalizationMs: state.finalizationMs,
    }),
  });
}
