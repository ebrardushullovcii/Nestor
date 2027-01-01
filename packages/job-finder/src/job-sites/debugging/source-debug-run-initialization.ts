import {
  type SourceDebugProgressEvent,
  jobSiteTarget,
  type SourceInstructionArtifact,
} from "@nestor/contracts";
import type { ProfileContext } from "../../shared/profile-context";
import type {
  SourceDebugTarget,
  SourceDebugPhaseHistory,
  SourceDebugRunState,
} from "./source-debug-run-state";
import {
  resolveSourceDebugRoute,
  createSourceDebugRun,
} from "./source-debug-run-setup";
import { buildSourceDebugProgressEmitter } from "./source-debug-progress";

export type SourceDebugWorkflowOptions = {
  reviewInstructionId: string | null;
  onProgress?: ((event: SourceDebugProgressEvent) => void) | undefined;
};

export function getSourceDebugTarget(ctx: ProfileContext, targetId: string) {
  const site = ctx.jobSites?.get(Number(targetId));
  if (!site) throw new Error(`Unknown discovery target '${targetId}'.`);
  const normalizedTarget = jobSiteTarget(site);
  return normalizedTarget;
}

export function loadSourceDebugInputs(ctx: ProfileContext) {
  return Promise.all([
    ctx.repository.getProfile(),
    ctx.repository.getSearchPreferences(),
    ctx.repository.listSourceInstructionArtifacts(),
  ]);
}

export function initializeSourceDebug(
  normalizedTarget: SourceDebugTarget,
  instructionArtifacts: readonly SourceInstructionArtifact[],
  options: SourceDebugWorkflowOptions,
) {
  const { reviewInstructionId, onProgress } = options;
  const { route, targetUrl, sourceDebugPhases, runId } =
    resolveSourceDebugRoute(
      normalizedTarget,
      instructionArtifacts,
      reviewInstructionId,
    );
  const progressEvents: SourceDebugProgressEvent[] = [];
  const emitProgress = buildSourceDebugProgressEmitter({
    runId,
    targetId: normalizedTarget.id,
    onProgress: (event) => {
      progressEvents.push(event);
      onProgress?.(event);
    },
  });

  const run = createSourceDebugRun(
    runId,
    normalizedTarget,
    sourceDebugPhases,
    targetUrl,
  );
  return {
    run,
    runId,
    progressEvents,
    emitProgress,
    route,
    targetUrl,
    sourceDebugPhases,
  };
}

export function createSourceDebugState({
  run,
  progressEvents,
  route,
}: ReturnType<typeof initializeSourceDebug>) {
  const history: SourceDebugPhaseHistory = {
    attempts: [],
    internalRuntimeFailureAttemptIds: new Set<string>(),
    strategyFingerprints: [],
    progressEvents,
  };
  const state: SourceDebugRunState = {
    run,
    synthesizedInstruction: route.reviewInstructionArtifact ?? null,
    browserSetupMs: null,
    finalizationMs: null,
    finishedEarlyAfterUsefulDraft: false,
    providerApiFailure: null,
  };
  return { history, state };
}
