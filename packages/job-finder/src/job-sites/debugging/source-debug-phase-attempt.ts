import {
  type SourceDebugPhase,
  type SourceDebugProgressEvent,
  SourceDebugWorkerAttemptSchema,
  SourceDebugPhaseEvidenceSchema,
  SourceDebugCompactionStateSchema,
} from "@nestor/contracts";
import type { inspectDebugPhaseEvidence } from "./source-debug-phase-evidence";
import type {
  SourceDebugRunState,
  SourceDebugTarget,
  SourceDebugResult,
} from "./source-debug-run-state";
import type { buildSourceDebugPhasePacket } from "./workspace-source-debug-helpers";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  prefixedLines,
  filterSourceDebugWarnings,
  formatStatusLabel,
} from "../instructions/source-instruction-filtering";
import { isAiProviderAccessMessage } from "@nestor/ai-providers";
import { buildSourceDebugTimingSummary } from "./source-debug-timing";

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
function describeSourceCheckStop(input: {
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

export function buildDebugPhaseAttempt(input: DebugPhaseAttemptInput) {
  const {
    attemptId,
    completion,
    outcome,
    debugFindings,
    visualArtifacts,
    internalRuntimeFailure,
    evidenceRefs,
    state,
    normalizedTarget,
    debugResult,
    phase,
    phasePacket,
    strategyFingerprint,
    nextPhase,
    progressEvents,
  } = input;
  const applyReadyCount = debugResult.jobs.filter(
    (job) => job.applyPath !== "unknown" || job.easyApplyEligible,
  ).length;
  const { confirmedFacts, listingPageUrls } = summarizePhaseEvidence(input);
  const { stopReason, emptyReplaySummary } = describePhaseTermination(input);
  const phaseTiming = buildSourceDebugTimingSummary(
    progressEvents.filter((event) => event.phase === phase),
    debugResult.startedAt,
    debugResult.completedAt,
  );

  const artifact = SourceDebugWorkerAttemptSchema.parse({
    id: attemptId,
    runId: state.run.id,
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
    attemptedActions: phaseAttemptedActions(input),
    blockerSummary: internalRuntimeFailure
      ? null
      : (emptyReplaySummary ?? stopReason),
    resultSummary: phaseResultSummary(input, {
      stopReason,
      emptyReplaySummary,
      applyReadyCount,
    }),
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
    compactionState: readPhaseCompactionState(debugResult),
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
  return { outcome, finalizedAttempt };
}

type DebugPhaseAttemptInput = ReturnType<typeof inspectDebugPhaseEvidence> & {
  state: SourceDebugRunState;
  normalizedTarget: SourceDebugTarget;
  debugResult: SourceDebugResult;
  phase: SourceDebugPhase;
  phasePacket: ReturnType<typeof buildSourceDebugPhasePacket>;
  strategyFingerprint: string;
  phasePrimaryStartingUrl: string;
  lastProgressUrl: string | null;
  nextPhase: SourceDebugPhase | null;
  progressEvents: SourceDebugProgressEvent[];
};
function summarizePhaseEvidence({
  debugFindings,
  visualArtifacts,
  debugResult,
}: DebugPhaseAttemptInput) {
  const confirmedFacts = uniqueStrings([
    ...(debugFindings?.summary ? [debugFindings.summary] : []),
    ...prefixedLines(
      "Reliable control: ",
      debugFindings?.reliableControls ?? [],
    ),
    ...prefixedLines("Filter note: ", debugFindings?.trickyFilters ?? []),
    ...prefixedLines("Navigation note: ", debugFindings?.navigationTips ?? []),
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
  return { confirmedFacts, listingPageUrls };
}
function describePhaseTermination({
  debugResult,
  completion,
  phase,
  phasePrimaryStartingUrl,
  lastProgressUrl,
  outcome,
  internalRuntimeFailure,
}: DebugPhaseAttemptInput) {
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
  return { stopReason, emptyReplaySummary };
}
function phaseAttemptedActions({
  phase,
  phasePrimaryStartingUrl,
  completion,
  debugFindings,
}: DebugPhaseAttemptInput) {
  return uniqueStrings([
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
  ]);
}
function phaseResultSummary(
  {
    debugFindings,
    phase,
    debugResult,
    internalRuntimeFailure,
  }: DebugPhaseAttemptInput,
  {
    stopReason,
    emptyReplaySummary,
    applyReadyCount,
  }: {
    stopReason: string | null;
    emptyReplaySummary: string | null;
    applyReadyCount: number;
  },
) {
  return (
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
              `${formatStatusLabel(phase)} produced no reusable evidence.`))
  );
}
function readPhaseCompactionState(debugResult: SourceDebugResult) {
  const parsedCompactionState = debugResult.agentMetadata?.compactionState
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

  return parsedCompactionState?.success ? parsedCompactionState.data : null;
}
