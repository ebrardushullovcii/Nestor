import type { SourceDebugTarget } from "./source-debug-run-state";
import {
  type SourceInstructionArtifact,
  type SourceDebugPhase,
  SourceDebugRunRecordSchema,
} from "@nestor/contracts";
import {
  resolveActiveSourceInstructionArtifact,
  resolveAdapterKind,
} from "../instructions/source-instruction-versions";
import { resolveSourceDebugPhases } from "./workspace-source-debug-helpers";

export function resolveSourceDebugRoute(
  normalizedTarget: SourceDebugTarget,
  instructionArtifacts: readonly SourceInstructionArtifact[],
  reviewInstructionId: string | null,
) {
  const targetUrl = (() => {
    try {
      return new URL(normalizedTarget.startingUrl);
    } catch {
      return null;
    }
  })();

  if (!targetUrl) {
    throw new Error(
      `Target '${normalizedTarget.label}' does not have a valid starting URL.`,
    );
  }

  const preservedRouteHintArtifact = resolveActiveSourceInstructionArtifact(
    normalizedTarget,
    instructionArtifacts,
  );
  const reviewInstructionArtifact = instructionArtifacts.find(
    (artifact) =>
      artifact.id === reviewInstructionId &&
      artifact.targetId === normalizedTarget.id,
  );
  if (reviewInstructionId !== null && !reviewInstructionArtifact)
    throw new Error(`Unknown source instruction '${reviewInstructionId}'.`);

  const adapterKind = resolveAdapterKind(normalizedTarget);
  const sourceDebugPhases = resolveSourceDebugPhases({
    target: normalizedTarget,
    instructionArtifact:
      reviewInstructionArtifact ?? preservedRouteHintArtifact,
  });
  const runId = `source_debug_${normalizedTarget.id}_${Date.now()}`;
  return {
    route: {
      normalizedTarget,
      adapterKind,
      reviewInstructionArtifact,
      preservedRouteHintArtifact,
    },
    targetUrl,
    sourceDebugPhases,
    runId,
  };
}

export function createSourceDebugRun(
  runId: string,
  normalizedTarget: SourceDebugTarget,
  sourceDebugPhases: SourceDebugPhase[],
  targetUrl: URL,
) {
  const run = SourceDebugRunRecordSchema.parse({
    id: runId,
    targetId: normalizedTarget.id,
    state: "running",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: null,
    activePhase: sourceDebugPhases[0] ?? null,
    phases: sourceDebugPhases,
    targetLabel: normalizedTarget.label,
    targetUrl: normalizedTarget.startingUrl,
    targetHostname: targetUrl.hostname,
    manualPrerequisiteSummary: null,
    finalSummary: null,
    attemptIds: [],
    phaseSummaries: [],
    instructionArtifactId: null,
  });
  return run;
}
