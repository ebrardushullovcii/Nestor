import { intendedAccountEmail } from "@nestor/contracts";
import { isAiProviderAccessMessage } from "@nestor/ai-providers";
import { browserAgentPermissionsOf } from "@nestor/contracts";
import { jobSiteTarget } from "@nestor/contracts";
import {
  SourceDebugCompactionStateSchema,
  SourceDebugEvidenceRefSchema,
  SourceDebugPhaseEvidenceSchema,
  SourceDebugRunRecordSchema,
  SourceDebugWorkerAttemptSchema,
  SourceInstructionArtifactSchema,
  SourceInstructionVerificationSchema,
  type AgentDebugFindings,
  type BrowserVisualEvidenceSummary,
  type SourceDebugProgressEvent,
  type SourceDebugPhase,
  type SourceDebugVisualFinding,
  type SourceInstructionArtifact,
  type SourceDebugWorkerAttempt,
} from "@nestor/contracts";
import { abortable } from "../job-search/async";
import { runSequentialArtifactOrchestrator } from "./orchestrator";
import {
  filterSourceDebugWarnings,
  formatStatusLabel,
  isInternalSourceDebugFailure,
  prefixedLines,
} from "./source-instructions";
import { uniqueStrings } from "../shared/shared";
import {
  buildSourceInstructionVersionInfo,
  resolveActiveSourceInstructionArtifact,
  resolveAdapterKind,
} from "./source-instruction-versions";
import { DEFAULT_ROLE, discoveryAdapters } from "../shared/workspace-defaults";
import {
  buildSourceDebugPhasePacket,
  buildSourceDebugPhaseSummary,
  classifySourceDebugAttemptOutcome,
  composeSourceDebugInstructions,
  deriveSourceDebugStartingUrls,
  getSourceDebugTargetJobCount,
  resolveSourceDebugCompletion,
  resolveSourceDebugPhases,
  shouldFinishSourceDebugEarly,
  synthesizeSourceInstructionArtifact,
} from "./workspace-service-helpers";
import type { ProfileContext } from "../shared/profile-context";
import {
  buildSourceDebugProgressEmitter,
  describeSourceDebugOpenFailure,
  summarizeAgentProgressForSourceDebug,
} from "./source-debug-progress";
import {
  buildSourceDebugRunTimingSummary,
  buildSourceDebugTimingSummary,
} from "./source-debug-timing";
import { runPublicProviderSourceCheck } from "./workspace-public-provider-source-check";
import { inferSourceIntelligenceFromTarget } from "./workspace-source-intelligence";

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

export async function runSourceDebugWorkflow(
  ctx: ProfileContext,
  targetId: string,
  executionSignal: AbortSignal,
  reviewInstructionId: string | null,
  onProgress?: (event: SourceDebugProgressEvent) => void,
) {
  const site = ctx.jobSites?.get(Number(targetId));
  if (!site) throw new Error(`Unknown discovery target '${targetId}'.`);
  const normalizedTarget = jobSiteTarget(site);
  const [profile, searchPreferences, instructionArtifacts] = await Promise.all([
    ctx.repository.getProfile(),
    ctx.repository.getSearchPreferences(),
    ctx.repository.listSourceInstructionArtifacts(),
  ]);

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
  const adapter = discoveryAdapters[adapterKind];
  const sourceDebugPhases = resolveSourceDebugPhases({
    target: normalizedTarget,
    instructionArtifact:
      reviewInstructionArtifact ?? preservedRouteHintArtifact,
  });
  const runId = `source_debug_${normalizedTarget.id}_${Date.now()}`;
  const progressEvents: SourceDebugProgressEvent[] = [];
  const emitProgress = buildSourceDebugProgressEmitter({
    runId,
    targetId: normalizedTarget.id,
    onProgress: (event) => {
      progressEvents.push(event);
      onProgress?.(event);
    },
  });

  let run = SourceDebugRunRecordSchema.parse({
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

  ctx.activeSourceDebugExecutionIdRef.current = runId;
  await ctx.persistSourceDebugRun(run);

  const attempts: SourceDebugWorkerAttempt[] = [];
  const internalRuntimeFailureAttemptIds = new Set<string>();
  const strategyFingerprints: string[] = [];
  let synthesizedInstruction: SourceInstructionArtifact | null =
    reviewInstructionArtifact ?? null;
  let browserSetupMs: number | null = null;
  let finalizationMs: number | null = null;
  let finishedEarlyAfterUsefulDraft = false;
  let providerApiFailure: { missingApiUrl: string; httpStatus: number } | null =
    null;

  try {
    await ctx.saveJobSiteMetadata(normalizedTarget.id, (currentTarget) => ({
      ...currentTarget,
      lastDebugRunId: run.id,
    }));
    executionSignal.throwIfAborted();
    const inferredSourceIntelligence = inferSourceIntelligenceFromTarget({
      target: normalizedTarget,
      currentArtifact: null,
    });

    if (inferredSourceIntelligence.provider?.apiAvailability === "available") {
      run = SourceDebugRunRecordSchema.parse({
        ...run,
        phases: ["replay_verification"],
        activePhase: "replay_verification",
        updatedAt: new Date().toISOString(),
      });
      await ctx.persistSourceDebugRun(run);
      emitProgress({
        phase: "replay_verification",
        waitReason: "extracting_jobs",
        message: `Checking the public ${inferredSourceIntelligence.provider.label} provider API for reusable source capabilities.`,
        currentUrl: normalizedTarget.startingUrl,
      });
      const publicProviderCheck = await runPublicProviderSourceCheck({
        target: normalizedTarget,
        source: adapterKind,
        runId: run.id,
        versionInfo: buildSourceInstructionVersionInfo(adapterKind),
        signal: executionSignal,
      });

      if (publicProviderCheck && "attempt" in publicProviderCheck) {
        const attempt = SourceDebugWorkerAttemptSchema.parse({
          ...publicProviderCheck.attempt,
          timing: buildSourceDebugTimingSummary(
            progressEvents.filter(
              (event) => event.phase === "replay_verification",
            ),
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
          message: `Saving verified ${inferredSourceIntelligence.provider.label} provider capabilities.`,
          currentUrl: normalizedTarget.startingUrl,
          jobsFound: publicProviderCheck.jobCount,
        });
        await ctx.repository.upsertSourceDebugEvidenceRefs(
          publicProviderCheck.evidenceRefs,
        );
        await ctx.repository.upsertSourceDebugAttempt(attempt);
        executionSignal.throwIfAborted();
        await ctx.repository.upsertSourceInstructionArtifact(instruction);
        await ctx.saveJobSiteMetadata(
          normalizedTarget.id,
          (currentTarget) => ({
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
          }),
          { health: "healthy", lane: "http" },
        );
        finalizationMs = Date.now() - finalizationStartedAtMs;
        const completedAt = new Date().toISOString();
        run = SourceDebugRunRecordSchema.parse({
          ...run,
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
            run,
            completedAt,
            browserSetupMs: null,
            finalReviewMs: null,
            finalizationMs,
          }),
        });
        await ctx.persistSourceDebugRun(run);
        return run;
      }

      providerApiFailure = publicProviderCheck;
      run = SourceDebugRunRecordSchema.parse({
        ...run,
        phases: sourceDebugPhases,
        activePhase: sourceDebugPhases[0] ?? null,
        updatedAt: new Date().toISOString(),
      });
      await ctx.persistSourceDebugRun(run);
    }

    await runSequentialArtifactOrchestrator<
      SourceDebugPhase,
      SourceDebugWorkerAttempt
    >({
      phases: sourceDebugPhases,
      beforePhase: async (phase) => {
        executionSignal.throwIfAborted();

        run = SourceDebugRunRecordSchema.parse({
          ...run,
          activePhase: phase,
          updatedAt: new Date().toISOString(),
        });
        await ctx.persistSourceDebugRun(run);
      },
      executePhase: async (phase, index) => {
        const phasePacket = buildSourceDebugPhasePacket(
          phase,
          run.phaseSummaries,
          strategyFingerprints,
          run.manualPrerequisiteSummary,
        );
        const strategyFingerprint = `${phase}:${adapterKind}:${phasePacket.strategyLabel?.toLowerCase() ?? "default"}`;
        strategyFingerprints.push(strategyFingerprint);
        const phaseInstructionArtifact =
          phase === "replay_verification"
            ? (reviewInstructionArtifact ?? synthesizedInstruction)
            : null;
        const phaseStartingUrlArtifact =
          reviewInstructionArtifact ?? synthesizedInstruction;
        const nextPhase = sourceDebugPhases[index + 1] ?? null;
        const currentRouteHintStartingUrls = deriveSourceDebugStartingUrls(
          normalizedTarget,
          phaseStartingUrlArtifact,
          phase,
        );
        const currentRunHasDistinctRouteHint =
          currentRouteHintStartingUrls.some(
            (url) => url !== normalizedTarget.startingUrl,
          );
        const preservedRouteHintStartingUrls =
          !reviewInstructionArtifact && !currentRunHasDistinctRouteHint
            ? deriveSourceDebugStartingUrls(
                normalizedTarget,
                preservedRouteHintArtifact,
                phase,
              )
            : [];
        const phaseStartingUrls = uniqueStrings(
          currentRunHasDistinctRouteHint
            ? [
                ...currentRouteHintStartingUrls,
                ...preservedRouteHintStartingUrls,
              ]
            : [
                ...preservedRouteHintStartingUrls,
                ...currentRouteHintStartingUrls,
              ],
        ).filter(Boolean);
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
          readIntendedAccountEmail: async () =>
            intendedAccountEmail(await ctx.repository.getProfile()),
          readBrowserPermissions: async () =>
            browserAgentPermissionsOf(await ctx.repository.getSettings()),
          userProfile: profile,
          searchPreferences: {
            targetRoles:
              searchPreferences.targetRoles.length > 0
                ? searchPreferences.targetRoles
                : [DEFAULT_ROLE],
            locations: searchPreferences.locations,
          },
          targetJobCount: getSourceDebugTargetJobCount(phase),
          startingUrls: phaseStartingUrls,
          siteLabel: `${normalizedTarget.label} ${formatStatusLabel(phase)}`,
          navigationHostnames: uniqueStrings([
            targetUrl.hostname,
            ...phaseStartingUrls.map((url) => new URL(url).hostname),
          ]),
          siteInstructions: composeSourceDebugInstructions(
            normalizedTarget,
            adapter,
            phase,
            phaseInstructionArtifact,
            phasePacket,
          ),
          toolUsageNotes: uniqueStrings([
            ...adapter.toolUsageNotes,
            "Prefer concise, high-confidence evidence over broad exploration.",
            "Stop when the phase goal has been proven or blocked.",
            ...(providerApiFailure
              ? [
                  `The public provider API at ${providerApiFailure.missingApiUrl} returned HTTP ${providerApiFailure.httpStatus}.`,
                ]
              : []),
          ]),
          taskPacket: phasePacket,
          relevantUrlSubstrings: adapter.relevantUrlSubstrings,
          skipSessionValidation: true,
          aiClient: ctx.aiClient,
          signal: executionSignal,
          onProgress: (progress) => {
            if (executionSignal.aborted) return;
            if (index === 0 && browserSetupMs === null)
              browserSetupMs = Date.now() - setupStartedAt;
            const summary = summarizeAgentProgressForSourceDebug(
              progress,
              phase,
            );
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
        const internalRuntimeFailure = isInternalSourceDebugFailure(
          debugResult.warning,
        );

        const outcome = classifySourceDebugAttemptOutcome(debugResult, phase);
        const completion = resolveSourceDebugCompletion(debugResult);
        const navigationFailure =
          completion.completionMode === "runtime_failed" &&
          describeSourceDebugOpenFailure(
            debugResult.warning,
            normalizedTarget.label,
          );
        if (navigationFailure)
          throw new Error(navigationFailure.technicalDetails);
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
          runId: run.id,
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
            runId: run.id,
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
              runId: run.id,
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
        if (providerApiFailure && phase === "site_structure_mapping") {
          evidenceRefs.push(
            SourceDebugEvidenceRefSchema.parse({
              id: `${attemptId}_provider_api`,
              runId: run.id,
              attemptId,
              targetId: normalizedTarget.id,
              phase,
              kind: "url",
              label: "Public provider API",
              capturedAt: debugResult.startedAt,
              url: providerApiFailure.missingApiUrl,
              storagePath: null,
              excerpt: `Public provider API returned HTTP ${providerApiFailure.httpStatus}.`,
            }),
          );
        }

        await ctx.repository.upsertSourceDebugEvidenceRefs(evidenceRefs);

        const applyReadyCount = debugResult.jobs.filter(
          (job) => job.applyPath !== "unknown" || job.easyApplyEligible,
        ).length;
        const confirmedFacts = uniqueStrings([
          ...(debugFindings?.summary ? [debugFindings.summary] : []),
          ...prefixedLines(
            "Reliable control: ",
            debugFindings?.reliableControls ?? [],
          ),
          ...prefixedLines("Filter note: ", debugFindings?.trickyFilters ?? []),
          ...prefixedLines(
            "Navigation note: ",
            debugFindings?.navigationTips ?? [],
          ),
          ...prefixedLines("Apply note: ", debugFindings?.applyTips ?? []),
          ...prefixedLines(
            "Visual evidence: ",
            visualArtifacts.visualEvidence.map((evidence) => evidence.summary),
          ),
          ...filterSourceDebugWarnings(debugFindings?.warnings ?? []),
        ]);
        const listingPageUrls = uniqueStrings(
          debugResult.jobs.flatMap((job) =>
            job.producingPageUrl &&
            job.producingPageUrl !== job.canonicalUrl &&
            job.producingPageUrl !== job.applicationUrl
              ? [job.producingPageUrl]
              : [],
          ),
        );
        let stopReason = debugResult.warning ?? null;
        if (!stopReason) {
          const mode = completion.completionMode;
          if (
            mode === "timed_out_with_partial_evidence" ||
            mode === "timed_out_without_evidence" ||
            mode === "stalled"
          ) {
            stopReason = describeSourceCheckStop({
              mode,
              phase,
              startingUrl: phasePrimaryStartingUrl,
              lastUrl: lastProgressUrl,
              jobsFound: debugResult.jobs.length,
              agentReason: completion.completionReason,
            });
          } else if (
            debugResult.agentMetadata?.incomplete ||
            (mode !== "structured_finish" && mode !== "forced_finish")
          ) {
            stopReason =
              completion.completionReason ??
              "Source check ended before it could verify the site.";
          }
        }
        const emptyReplaySummary =
          phase === "replay_verification" && outcome === "exhausted_no_progress"
            ? internalRuntimeFailure
              ? "Replay verification did not complete because the agent runtime failed."
              : stopReason &&
                  (isAiProviderAccessMessage(stopReason) ||
                    completion.completionMode === "runtime_failed")
                ? stopReason
                : ["Replay recorded no posting samples.", stopReason]
                    .filter(Boolean)
                    .join(" ")
            : null;
        const phaseTiming = buildSourceDebugTimingSummary(
          progressEvents.filter((event) => event.phase === phase),
          debugResult.startedAt,
          debugResult.completedAt,
        );

        const artifact = SourceDebugWorkerAttemptSchema.parse({
          id: attemptId,
          runId: run.id,
          targetId: normalizedTarget.id,
          phase,
          startedAt: debugResult.startedAt,
          completedAt: debugResult.completedAt,
          outcome,
          completionMode: completion.completionMode,
          completionReason: completion.completionReason,
          strategyLabel: phasePacket.strategyLabel ?? formatStatusLabel(phase),
          strategyFingerprint,
          confirmedFacts,
          attemptedActions: uniqueStrings([
            `Started from ${phasePrimaryStartingUrl}.`,
            ...(phase === "apply_path_validation"
              ? [
                  "Inspected discovered jobs for apply entry points without submitting an application.",
                ]
              : []),
            ...(completion.phaseEvidence?.attemptedControls ?? []),
            ...prefixedLines(
              "Validated behavior: ",
              debugFindings?.reliableControls ?? [],
            ),
            ...prefixedLines(
              "Validated navigation: ",
              debugFindings?.navigationTips ?? [],
            ),
          ]),
          blockerSummary: internalRuntimeFailure
            ? null
            : (emptyReplaySummary ?? stopReason),
          resultSummary:
            emptyReplaySummary ??
            debugFindings?.summary ??
            (phase === "replay_verification"
              ? debugResult.jobs.length > 0
                ? `Replay recorded ${debugResult.jobs.length} posting sample${debugResult.jobs.length === 1 ? "" : "s"}.`
                : internalRuntimeFailure
                  ? "Replay verification did not complete because the agent runtime failed."
                  : (stopReason ?? "Replay recorded no posting samples.")
              : phase === "apply_path_validation"
                ? applyReadyCount > 0
                  ? `Apply path validation confirmed reusable apply guidance on ${applyReadyCount} job${applyReadyCount === 1 ? "" : "s"} without submitting.`
                  : internalRuntimeFailure
                    ? "Apply path validation did not complete because the agent runtime failed."
                    : (debugResult.warning ??
                      "Apply path validation did not confirm a reusable apply path.")
                : debugResult.jobs.length > 0
                  ? `${formatStatusLabel(phase)} found ${debugResult.jobs.length} credible job result${debugResult.jobs.length === 1 ? "" : "s"}.`
                  : internalRuntimeFailure
                    ? `${formatStatusLabel(phase)} did not complete because the agent runtime failed.`
                    : (debugResult.warning ??
                      `${formatStatusLabel(phase)} produced no reusable evidence.`)),
          confidenceScore:
            phase === "apply_path_validation"
              ? applyReadyCount > 0
                ? 76
                : 42
              : debugResult.jobs.length > 0
                ? 80
                : 45,
          nextRecommendedStrategies:
            phase === "replay_verification"
              ? []
              : nextPhase
                ? [formatStatusLabel(nextPhase)]
                : [],
          avoidStrategyFingerprints: [strategyFingerprint],
          evidenceRefIds: evidenceRefs.map((evidenceRef) => evidenceRef.id),
          phaseEvidence:
            listingPageUrls.length > 0
              ? SourceDebugPhaseEvidenceSchema.parse({
                  ...completion.phaseEvidence,
                  listingPageUrls,
                })
              : completion.phaseEvidence,
          visualEvidence: visualArtifacts.visualEvidence,
          compactionState: (() => {
            const parsedCompactionState = debugResult.agentMetadata
              ?.compactionState
              ? SourceDebugCompactionStateSchema.safeParse(
                  debugResult.agentMetadata.compactionState,
                )
              : null;

            if (parsedCompactionState && !parsedCompactionState.success) {
              console.warn(
                "[Source Debug] Ignoring invalid compaction state from browser runtime.",
                parsedCompactionState.error,
              );
            }

            return parsedCompactionState?.success
              ? parsedCompactionState.data
              : null;
          })(),
          timing: phaseTiming,
        });
        const visualResultSummary = artifact.visualEvidence[0]?.summary;
        const attemptResultSummary =
          !debugFindings?.summary &&
          visualResultSummary &&
          artifact.resultSummary.includes("produced no reusable evidence")
            ? `Visual evidence noted: ${visualResultSummary}`
            : artifact.resultSummary;
        const finalizedAttempt = SourceDebugWorkerAttemptSchema.parse({
          ...artifact,
          resultSummary: attemptResultSummary,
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
          finishedEarlyAfterUsefulDraft = true;
        }

        return {
          artifact: finalizedAttempt,
          stop:
            outcome === "blocked_auth" ||
            outcome === "blocked_manual_step" ||
            shouldStopEarly,
        };
      },
      afterPhase: async (phase, _index, attempt) => {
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
          run = SourceDebugRunRecordSchema.parse({
            ...run,
            state: "paused_manual",
            updatedAt: pausedAt,
            completedAt: pausedAt,
            manualPrerequisiteSummary: attempt.blockerSummary,
            finalSummary: attempt.resultSummary,
            attemptIds: [...run.attemptIds, attempt.id],
            phaseSummaries: [...run.phaseSummaries, phaseSummary],
            timing: buildSourceDebugRunTimingSummary({
              events: progressEvents,
              run,
              completedAt: pausedAt,
              browserSetupMs,
              finalReviewMs: null,
              finalizationMs,
            }),
          });
          await ctx.persistSourceDebugRun(run);
          return;
        }

        run = SourceDebugRunRecordSchema.parse({
          ...run,
          updatedAt: new Date().toISOString(),
          attemptIds: [...run.attemptIds, attempt.id],
          phaseSummaries: [...run.phaseSummaries, phaseSummary],
        });

        if (attempt.completionMode === "interrupted") {
          await ctx.persistSourceDebugRun(run);
          throw new DOMException("Aborted", "AbortError");
        }

        if (
          phase !== "replay_verification" &&
          !internalRuntimeFailureAttemptIds.has(attempt.id)
        ) {
          synthesizedInstruction = synthesizeSourceInstructionArtifact(
            normalizedTarget,
            run,
            attempts,
            adapterKind,
            null,
            synthesizedInstruction ?? preservedRouteHintArtifact,
            providerApiFailure?.missingApiUrl,
          );
        }

        await ctx.persistSourceDebugRun(run);
      },
    });

    executionSignal.throwIfAborted();
    if (run.state === "paused_manual") {
      return run;
    }

    const replayAttempt = attempts.findLast(
      (attempt) => attempt.phase === "replay_verification",
    );
    const agentUnavailable = replayAttempt
      ? internalRuntimeFailureAttemptIds.has(replayAttempt.id)
      : attempts.length > 0 &&
        attempts.every((attempt) =>
          internalRuntimeFailureAttemptIds.has(attempt.id),
        );
    if (
      agentUnavailable ||
      replayAttempt?.completionMode === "runtime_failed"
    ) {
      const completedAt = new Date().toISOString();
      run = SourceDebugRunRecordSchema.parse({
        ...run,
        state: "failed",
        updatedAt: completedAt,
        completedAt,
        activePhase: null,
        finalSummary: agentUnavailable
          ? "The agent service was unavailable. Retry this site check when the service is available."
          : (replayAttempt?.blockerSummary ??
            "Replay verification could not run."),
        timing: buildSourceDebugRunTimingSummary({
          events: progressEvents,
          run,
          completedAt,
          browserSetupMs,
          finalReviewMs: null,
          finalizationMs,
        }),
      });
      await ctx.persistSourceDebugRun(run);
      await ctx.saveJobSiteMetadata(
        normalizedTarget.id,
        (currentTarget) => ({
          ...currentTarget,
          lastDebugRunId: run.id,
          staleReason: run.finalSummary,
        }),
        { health: "failed" },
      );
      return run;
    }

    const replayPassed = replayAttempt?.outcome === "succeeded";
    const replayFailed =
      !finishedEarlyAfterUsefulDraft &&
      (!replayAttempt || replayAttempt.outcome === "exhausted_no_progress");
    const verification = SourceInstructionVerificationSchema.parse({
      id: `source_instruction_verification_${run.id}`,
      replayRunId: run.id,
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

    const finalizedInstruction = synthesizeSourceInstructionArtifact(
      normalizedTarget,
      run,
      attempts,
      adapterKind,
      verification,
      reviewInstructionArtifact ??
        synthesizedInstruction ??
        preservedRouteHintArtifact,
      providerApiFailure?.missingApiUrl,
    );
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
    emitProgress({
      waitReason: "finalizing",
      message: "Saving the final source instructions and verification result.",
      currentUrl: normalizedTarget.startingUrl,
      jobsFound: successfulAttemptCount,
    });
    executionSignal.throwIfAborted();
    const finalizationStartedAtMs = Date.now();
    if (instructionToPersist)
      await ctx.repository.upsertSourceInstructionArtifact(
        instructionToPersist,
      );
    await ctx.saveJobSiteMetadata(
      normalizedTarget.id,
      (currentTarget) => ({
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
        lastDebugRunId: run.id,
        staleReason: verification.reason,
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
    finalizationMs = Date.now() - finalizationStartedAtMs;
    const completedAt = new Date().toISOString();
    run = SourceDebugRunRecordSchema.parse({
      ...run,
      state:
        verification.outcome === "passed"
          ? "completed"
          : finishedEarlyAfterUsefulDraft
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
        run,
        completedAt,
        browserSetupMs,
        finalReviewMs: null,
        finalizationMs,
      }),
    });
    await ctx.persistSourceDebugRun(run);
  } catch (error) {
    const interrupted =
      executionSignal.aborted ||
      (error instanceof Error && error.name === "AbortError");
    const openFailure = interrupted
      ? null
      : describeSourceDebugOpenFailure(error, normalizedTarget.label);
    const completedAt = new Date().toISOString();
    if (openFailure) {
      await ctx.repository
        .upsertSourceDebugEvidenceRefs([
          SourceDebugEvidenceRefSchema.parse({
            id: `${run.id}_open_failure_technical_details`,
            runId: run.id,
            attemptId: `${run.id}_open_failure`,
            targetId: normalizedTarget.id,
            phase: run.activePhase ?? run.phases[0] ?? "access_auth_probe",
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
    run = SourceDebugRunRecordSchema.parse({
      ...run,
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
        run,
        completedAt,
        browserSetupMs,
        finalReviewMs: null,
        finalizationMs,
      }),
    });
    await ctx.persistSourceDebugRun(run);
    if (openFailure) {
      await ctx.saveJobSiteMetadata(
        normalizedTarget.id,
        (currentTarget) => ({
          ...currentTarget,
          staleReason: run.finalSummary,
        }),
        { health: "failed" },
      );
    }
    if (!interrupted && !openFailure) {
      throw error;
    }
  }

  return run;
}

/** What each check phase is doing, in the words a source row can show. */
function describeSourceCheckPhaseActivity(phase: SourceDebugPhase): string {
  switch (phase) {
    case "access_auth_probe":
      return "checking whether the site opens without a sign-in";
    case "site_structure_mapping":
      return "learning how the site works: where the jobs are, how search behaves, and how applying starts";
    case "search_filter_probe":
      return "trying the site's search and filters";
    case "job_detail_validation":
      return "opening job pages to read their details";
    case "apply_path_validation":
      return "looking for how an application starts";
    case "replay_verification":
      return "re-running the saved steps to confirm they still find jobs";
    default:
      return "checking the site";
  }
}

/**
 * The agent's own wording for a stop ("the phase timed out before the worker
 * returned a structured finish call", "nothing new after N tries") is kept
 * on the attempt for engineers; the source row gets a sentence that says
 * where the check was, why it stopped, what it managed, and what to do next.
 */
export function describeSourceCheckStop(input: {
  mode:
    | "stalled"
    | "timed_out_with_partial_evidence"
    | "timed_out_without_evidence";
  phase: SourceDebugPhase;
  startingUrl: string;
  lastUrl: string | null;
  jobsFound: number;
  agentReason: string | null;
}): string {
  const host = (() => {
    try {
      return new URL(input.startingUrl).hostname.replace(/^www\./, "");
    } catch {
      return "this site";
    }
  })();
  const activity = describeSourceCheckPhaseActivity(input.phase);
  const why =
    input.mode === "stalled"
      ? input.agentReason && !/^Nothing new appeared/.test(input.agentReason)
        ? `Job Finder stopped on ${host} while ${activity} because it got stuck: ${input.agentReason.replace(/\.?$/, ".")}`
        : `Job Finder stopped on ${host} while ${activity} because the site kept showing the same thing: nothing new appeared after repeated tries, even after it changed approach.`
      : `Job Finder hit its safety limit on ${host} while ${activity}, which means it kept working without reaching a conclusion.`;
  const progress =
    input.jobsFound > 0
      ? ` It recorded ${input.jobsFound} posting sample${input.jobsFound === 1 ? "" : "s"} before stopping.`
      : "";
  const where =
    input.lastUrl && input.lastUrl !== input.startingUrl
      ? ` The last page it reached was ${input.lastUrl}.`
      : "";
  return `${why}${progress}${where} Check this source again; if it keeps stopping at the same point, open ${host} in the browser to see what the site shows.`;
}
