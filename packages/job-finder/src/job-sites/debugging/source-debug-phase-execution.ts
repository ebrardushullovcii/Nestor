import {
  type SourceDebugPhase,
  type SourceDebugWorkerAttempt,
  SourceDebugRunRecordSchema,
  browserAgentPermissionsOf,
} from "@nestor/contracts";
import { afterSourceDebugPhase } from "./source-debug-phase-recording";
import {
  prepareSourceDebugPhase,
  sourceDebugBrowserRequest,
} from "./source-debug-browser-request";
import { formatStatusLabel } from "../instructions/source-instruction-filtering";
import { summarizeAgentProgressForSourceDebug } from "./source-debug-progress";
import { abortable } from "../../job-search/discovery/search-concurrency";
import { inspectDebugPhaseEvidence } from "./source-debug-phase-evidence";
import { buildDebugPhaseAttempt } from "./source-debug-phase-attempt";
import { shouldFinishSourceDebugEarly } from "./workspace-source-debug-helpers";

import type { SourceDebugPhasePorts } from "./source-debug-run-state";

export function createSourceDebugPhaseHandlers(ports: SourceDebugPhasePorts) {
  const { sourceDebugPhases } = ports;
  return {
    phases: sourceDebugPhases,
    beforePhase: (phase: SourceDebugPhase) =>
      beforeSourceDebugPhase(ports, phase),
    executePhase: (phase: SourceDebugPhase, index: number) =>
      executeSourceDebugPhase(ports, phase, index),
    afterPhase: (
      phase: SourceDebugPhase,
      _index: number,
      attempt: SourceDebugWorkerAttempt | null,
    ) => afterSourceDebugPhase(ports, phase, attempt),
  };
}

async function beforeSourceDebugPhase(
  { ctx, state, executionSignal }: SourceDebugPhasePorts,
  phase: SourceDebugPhase,
) {
  executionSignal.throwIfAborted();

  state.run = SourceDebugRunRecordSchema.parse({
    ...state.run,
    activePhase: phase,
    updatedAt: new Date().toISOString(),
  });
  await ctx.persistSourceDebugRun(state.run);
}

async function executeSourceDebugPhase(
  ports: SourceDebugPhasePorts,
  phase: SourceDebugPhase,
  index: number,
) {
  const {
    ctx,
    state,
    route,
    history,
    emitProgress,
    executionSignal,
    sourceDebugPhases,
  } = ports;
  const { normalizedTarget, adapterKind } = route;
  const { attempts, progressEvents, internalRuntimeFailureAttemptIds } =
    history;
  const {
    phasePacket,
    strategyFingerprint,
    phaseInstructionArtifact,
    phaseStartingUrls,
    nextPhase,
  } = prepareSourceDebugPhase(
    { state, route, history, sourceDebugPhases },
    phase,
    index,
  );
  let lastProgressUrl: string | null = null;
  const phasePrimaryStartingUrl =
    phaseStartingUrls[0] ?? normalizedTarget.startingUrl;
  // Discovery opens and navigates its own page with the run signal.
  // A separate openSession here would navigate once without cancellation.
  const setupStartedAt = Date.now();
  emitProgress({
    phase,
    waitReason: "starting_browser",
    message: `Opening ${normalizedTarget.label} for ${formatStatusLabel(phase)}.`,
    currentUrl: phasePrimaryStartingUrl,
  });
  if (!ctx.browserRuntime.runAgentDiscovery) {
    throw new Error(
      "Browser runtime does not support agent discovery for source debugging.",
    );
  }
  executionSignal.throwIfAborted();
  const discovery = ctx.browserRuntime.runAgentDiscovery(adapterKind, {
    browserPermissions: browserAgentPermissionsOf(
      await ctx.repository.getSettings(),
    ),
    ...sourceDebugBrowserRequest(ports, {
      phase,
      phasePacket,
      phaseInstructionArtifact,
      phaseStartingUrls,
    }),
    onProgress: (progress) => {
      if (executionSignal.aborted) return;
      if (index === 0 && state.browserSetupMs === null)
        state.browserSetupMs = Date.now() - setupStartedAt;
      const summary = summarizeAgentProgressForSourceDebug(progress, phase);
      if (progress.currentUrl) lastProgressUrl = progress.currentUrl;
      emitProgress({
        phase,
        waitReason: summary.waitReason,
        message: summary.message,
        currentUrl: progress.currentUrl,
        stepCount: progress.stepCount,
        jobsFound: progress.jobsFound,
      });
    },
  });
  // A host can still be attaching to Chrome before it has a page to close.
  const debugResult = await abortable(discovery, executionSignal);
  executionSignal.throwIfAborted();
  const result = inspectDebugPhaseEvidence(
    state,
    normalizedTarget,
    {
      debugResult,
      phase,
      phasePrimaryStartingUrl,
      internalRuntimeFailureAttemptIds,
    },
    emitProgress,
  );
  await ctx.repository.upsertSourceDebugEvidenceRefs(result.evidenceRefs);
  const { outcome, finalizedAttempt } = buildDebugPhaseAttempt({
    ...result,
    state,
    normalizedTarget,
    debugResult,
    phase,
    phasePacket,
    strategyFingerprint,
    phasePrimaryStartingUrl,
    lastProgressUrl,
    nextPhase,
    progressEvents,
  });
  // The replay is what turns guidance from draft into validated, and
  // it is short. It is never skipped for having "enough" evidence.
  const shouldStopEarly =
    phase !== "site_structure_mapping" &&
    shouldFinishSourceDebugEarly({
      attempts: [...attempts, finalizedAttempt],
      currentPhase: phase,
    });

  if (shouldStopEarly) {
    state.finishedEarlyAfterUsefulDraft = true;
  }

  return {
    artifact: finalizedAttempt,
    stop:
      outcome === "blocked_auth" ||
      outcome === "blocked_manual_step" ||
      shouldStopEarly,
  };
}
