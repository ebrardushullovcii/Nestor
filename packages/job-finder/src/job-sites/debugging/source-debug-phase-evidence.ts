import {
  type SourceDebugVisualFinding,
  type BrowserVisualEvidenceSummary,
  type AgentDebugFindings,
  type SourceDebugPhase,
  SourceDebugEvidenceRefSchema,
} from "@nestor/contracts";
import type {
  SourceDebugRunState,
  SourceDebugTarget,
  SourceDebugResult,
  SourceDebugProgress,
} from "./source-debug-run-state";
import {
  isInternalSourceDebugFailure,
  formatStatusLabel,
} from "../instructions/source-instruction-filtering";
import {
  classifySourceDebugAttemptOutcome,
  resolveSourceDebugCompletion,
} from "./workspace-source-debug-helpers";
import { describeSourceDebugOpenFailure } from "./source-debug-progress";

/** What each check phase is doing, in the words a source row can show. */
function buildSourceDebugVisualEvidenceSummary(
  finding: SourceDebugVisualFinding,
): BrowserVisualEvidenceSummary {
  return {
    snapshotId: finding.snapshotId,
    observationSetId: finding.observationSetId,
    summary: finding.summary,
    capturedAt: finding.capturedAt,
    storagePath: finding.storagePath,
    retention: finding.retention,
    redactionLevel: finding.redactionLevel,
    confidence: finding.confidence,
    reconciliationStatus: finding.reconciliationStatus,
  };
}

function buildSourceDebugVisualArtifacts(input: {
  attemptId: string;
  debugFindings: AgentDebugFindings | null;
  phase: SourceDebugPhase;
  phaseVisualFindings: readonly SourceDebugVisualFinding[];
  runId: string;
  targetId: string;
}) {
  const observationSetsById = new Map(
    (input.debugFindings?.visualObservationSets ?? []).map((observationSet) => [
      observationSet.id,
      observationSet,
    ]),
  );
  const evidenceByKey = new Map<string, BrowserVisualEvidenceSummary>();

  for (const finding of input.debugFindings?.visualFindings ?? []) {
    const key = `${finding.snapshotId}:${finding.observationSetId}`;
    evidenceByKey.set(key, finding);
  }

  for (const finding of input.phaseVisualFindings) {
    const key = `${finding.snapshotId}:${finding.observationSetId}`;
    if (!evidenceByKey.has(key)) {
      evidenceByKey.set(key, buildSourceDebugVisualEvidenceSummary(finding));
    }
  }

  const visualEvidence = [...evidenceByKey.values()];
  const evidenceRefs = visualEvidence.flatMap((evidence, index) => {
    if (!evidence.storagePath) {
      return [];
    }

    const observationSet =
      observationSetsById.get(evidence.observationSetId) ?? null;

    return [
      SourceDebugEvidenceRefSchema.parse({
        id: `${input.attemptId}_visual_${index + 1}`,
        runId: input.runId,
        attemptId: input.attemptId,
        targetId: input.targetId,
        phase: input.phase,
        kind: "screenshot",
        label: "Visual source-debug evidence",
        capturedAt: evidence.capturedAt,
        url: observationSet?.url ?? null,
        storagePath: evidence.storagePath,
        excerpt: evidence.summary,
        visualSnapshotId: evidence.snapshotId,
        visualObservationSetId: evidence.observationSetId,
        visualMode: null,
        visualRetention: {
          retention: evidence.retention,
          redactionLevel: evidence.redactionLevel,
          reason:
            "Source-debug visual evidence explains a phase outcome or blocker.",
        },
        visualObservations: observationSet,
      }),
    ];
  });

  return {
    evidenceRefs,
    visualEvidence,
  };
}

export function inspectDebugPhaseEvidence(
  state: SourceDebugRunState,
  normalizedTarget: SourceDebugTarget,
  {
    debugResult,
    phase,
    phasePrimaryStartingUrl,
    internalRuntimeFailureAttemptIds,
  }: {
    debugResult: SourceDebugResult;
    phase: SourceDebugPhase;
    phasePrimaryStartingUrl: string;
    internalRuntimeFailureAttemptIds: Set<string>;
  },
  emitProgress: SourceDebugProgress,
) {
  const internalRuntimeFailure = isInternalSourceDebugFailure(
    debugResult.warning,
  );

  const outcome = classifySourceDebugAttemptOutcome(debugResult, phase);
  const completion = resolveSourceDebugCompletion(debugResult);
  const navigationFailure =
    completion.completionMode === "runtime_failed" &&
    describeSourceDebugOpenFailure(debugResult.warning, normalizedTarget.label);
  if (navigationFailure) throw new Error(navigationFailure.technicalDetails);
  const attemptId = `source_debug_attempt_${phase}_${Date.now()}`;
  if (internalRuntimeFailure) {
    internalRuntimeFailureAttemptIds.add(attemptId);
  }
  const debugFindings = debugResult.agentMetadata?.debugFindings ?? null;
  const visualArtifacts = buildSourceDebugVisualArtifacts({
    attemptId,
    debugFindings,
    phase,
    phaseVisualFindings: completion.phaseEvidence?.visualFindings ?? [],
    runId: state.run.id,
    targetId: normalizedTarget.id,
  });
  emitProgress({
    phase,
    waitReason: "persisting_results",
    message: `Saving the findings from ${formatStatusLabel(phase)}.`,
    currentUrl:
      debugResult.jobs[0]?.canonicalUrl ?? normalizedTarget.startingUrl,
    stepCount: debugResult.agentMetadata?.steps ?? 0,
    jobsFound: debugResult.jobs.length,
  });
  const evidenceRefs = [
    SourceDebugEvidenceRefSchema.parse({
      id: `${attemptId}_start`,
      runId: state.run.id,
      attemptId,
      targetId: normalizedTarget.id,
      phase,
      kind: "url",
      label: "Starting URL",
      capturedAt: new Date().toISOString(),
      url: phasePrimaryStartingUrl,
      storagePath: null,
      excerpt: debugResult.warning ?? null,
    }),
    ...debugResult.jobs.slice(0, 3).map((job, evidenceIndex) =>
      SourceDebugEvidenceRefSchema.parse({
        id: `${attemptId}_job_${evidenceIndex + 1}`,
        runId: state.run.id,
        attemptId,
        targetId: normalizedTarget.id,
        phase,
        kind: "url",
        label: `${job.title} at ${job.company}`,
        capturedAt: new Date().toISOString(),
        url: job.canonicalUrl,
        storagePath: null,
        excerpt: job.summary ?? job.description ?? null,
      }),
    ),
    ...visualArtifacts.evidenceRefs,
  ];
  if (state.providerApiFailure && phase === "site_structure_mapping") {
    evidenceRefs.push(
      SourceDebugEvidenceRefSchema.parse({
        id: `${attemptId}_provider_api`,
        runId: state.run.id,
        attemptId,
        targetId: normalizedTarget.id,
        phase,
        kind: "url",
        label: "Public provider API",
        capturedAt: debugResult.startedAt,
        url: state.providerApiFailure.missingApiUrl,
        storagePath: null,
        excerpt: `Public provider API returned HTTP ${state.providerApiFailure.httpStatus}.`,
      }),
    );
  }
  return {
    attemptId,
    completion,
    outcome,
    debugFindings,
    visualArtifacts,
    internalRuntimeFailure,
    evidenceRefs,
  };
}
