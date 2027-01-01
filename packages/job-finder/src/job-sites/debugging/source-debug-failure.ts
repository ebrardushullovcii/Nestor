import type { ProfileContext } from "../../shared/profile-context";
import type {
  SourceDebugRunState,
  SourceDebugTarget,
} from "./source-debug-run-state";
import {
  type SourceDebugProgressEvent,
  SourceDebugEvidenceRefSchema,
  SourceDebugRunRecordSchema,
} from "@nestor/contracts";
import { describeSourceDebugOpenFailure } from "./source-debug-progress";
import { buildSourceDebugRunTimingSummary } from "./source-debug-timing";

export function describeSourceDebugFailure(
  executionSignal: AbortSignal,
  normalizedTarget: SourceDebugTarget,
  error: unknown,
): FailureDetails {
  const interrupted =
    executionSignal.aborted ||
    (error instanceof Error && error.name === "AbortError");
  const openFailure = interrupted
    ? null
    : describeSourceDebugOpenFailure(error, normalizedTarget.label);
  const completedAt = new Date().toISOString();
  return { interrupted, openFailure, completedAt };
}

type FailureDetails = {
  interrupted: boolean;
  openFailure: ReturnType<typeof describeSourceDebugOpenFailure> | null;
  completedAt: string;
};

export function saveOpenFailureEvidence(
  ctx: ProfileContext,
  state: SourceDebugRunState,
  normalizedTarget: SourceDebugTarget,
  {
    openFailure,
    completedAt,
  }: FailureDetails & {
    openFailure: NonNullable<FailureDetails["openFailure"]>;
  },
) {
  return ctx.repository
    .upsertSourceDebugEvidenceRefs([
      SourceDebugEvidenceRefSchema.parse({
        id: `${state.run.id}_open_failure_technical_details`,
        runId: state.run.id,
        attemptId: `${state.run.id}_open_failure`,
        targetId: normalizedTarget.id,
        phase:
          state.run.activePhase ?? state.run.phases[0] ?? "access_auth_probe",
        kind: "note",
        label: "Technical details",
        capturedAt: completedAt,
        url: normalizedTarget.startingUrl,
        storagePath: null,
        excerpt: openFailure.technicalDetails,
      }),
    ])
    .catch(() => {});
}

export function finishFailedSourceDebugRun(
  state: SourceDebugRunState,
  { interrupted, openFailure, completedAt }: FailureDetails,
  progressEvents: SourceDebugProgressEvent[],
  error: unknown,
) {
  state.run = SourceDebugRunRecordSchema.parse({
    ...state.run,
    state: interrupted ? "cancelled" : "failed",
    updatedAt: completedAt,
    completedAt,
    activePhase: null,
    finalSummary: interrupted
      ? "Source debug run was interrupted before completion."
      : (openFailure?.summary ??
        `Source debug run failed: ${error instanceof Error ? error.message : "Unknown error"}`),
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

export function saveOpenFailureMetadata(
  ctx: ProfileContext,
  state: SourceDebugRunState,
  normalizedTarget: SourceDebugTarget,
) {
  return ctx.saveJobSiteMetadata(
    normalizedTarget.id,
    (currentTarget) => ({
      ...currentTarget,
      staleReason: state.run.finalSummary,
    }),
    { health: "failed" },
  );
}

export function rethrowUnexpectedSourceDebugFailure(
  { interrupted, openFailure }: FailureDetails,
  error: unknown,
) {
  if (!interrupted && !openFailure) {
    throw error;
  }
}
