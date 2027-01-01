import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  SourceDebugPhaseSummarySchema,
  type JobDiscoveryTarget,
  type SourceDebugPhase,
  type SourceDebugPhaseCompletionMode,
  type SourceDebugPhaseEvidence,
  type SourceDebugPhaseSummary,
  type SourceDebugWorkerAttempt,
  type SourceInstructionArtifact,
} from "@nestor/contracts";
import { formatStatusLabel } from "../instructions/source-instruction-filtering";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  canonicalizeRouteForReuse,
  resolveRouteKindForReuse,
} from "../route-evidence/source-route-reuse";

export function buildSourceDebugPhasePacket(
  phase: SourceDebugPhase,
  phaseSummaries: readonly SourceDebugPhaseSummary[],
  strategyFingerprintHistory: readonly string[],
  manualPrerequisiteState: string | null,
) {
  const priorPhaseSummary =
    phaseSummaries[phaseSummaries.length - 1]?.summary ?? null;
  const knownFacts = uniqueStrings(
    phaseSummaries.flatMap((summary) => summary.confirmedFacts),
  );
  const phaseGoalByPhase: Record<SourceDebugPhase, string> = {
    access_auth_probe:
      "Verify whether the site is reachable, bounded to the hostname, and blocked by auth or consent.",
    site_structure_mapping:
      "Learn how this site works so a future search can use it well: whether it opens without a sign-in, where the job list lives and the best repeatable way to reach it, which search and filter controls really change results (and which mislead), how job pages are laid out and addressed, and how applying starts. Sample a few postings to prove each point; do not collect jobs for their own sake.",
    search_filter_probe:
      "Find search controls or filters that change the result set in a reliable way.",
    job_detail_validation:
      "Open multiple job details and confirm stable identity and canonical URLs.",
    apply_path_validation:
      "Check whether discovered jobs expose a stable apply path and capture safe apply guidance without submitting.",
    replay_verification:
      "Follow the draft guidance from scratch to the listings and verify that a future search can extract postings and open their details.",
  };
  const successCriteriaByPhase: Record<SourceDebugPhase, string[]> = {
    access_auth_probe: [
      "Reach the target site safely",
      "Detect login or manual blockers honestly",
    ],
    site_structure_mapping: [
      "Say whether the site opens without a sign-in, and what it wants if not",
      "Find the best repeatable route to the job list and to a job's own page",
      "Prove at least one search, filter, pagination, or show-all control changes the result set, or say that none could be confirmed",
      "Say how applying starts (on the site, on the employer's site, or behind an account) without sending anything",
    ],
    search_filter_probe: [
      "Probe the obvious visible search box plus the first visible filters on the homepage and jobs/results route when those surfaces exist",
      "Prove at least one search, filter, recommendation route, pagination pattern, or result-expansion control changes the result set, or record that none could be confirmed",
      "Record stable search/filter behavior and any misleading or decorative controls",
    ],
    job_detail_validation: [
      "Open multiple job details",
      "Confirm stable job identity or URL patterns",
    ],
    apply_path_validation: [
      "Identify the apply path exposed by the source",
      "Record safe apply-entry guidance without submitting",
    ],
    replay_verification: [
      "Reach the job listings using the draft guidance",
      "Record structured posting samples with extract_jobs on the page or save_jobs_from_data from observed API data",
      "Open a posting detail page and confirm its identity before calling finish",
    ],
  };
  const phaseStopConditionsByPhase: Partial<
    Record<SourceDebugPhase, string[]>
  > = {
    search_filter_probe: [
      "Do not stop before checking the obvious visible search controls and top-level filters unless auth or site protection blocks progress.",
      "If recommendation chips, curated collections, or show-all links are visible, check whether at least one leads to a reusable preselected list before stopping.",
    ],
  };

  return {
    phase,
    phaseGoal: phaseGoalByPhase[phase],
    knownFacts,
    priorPhaseSummary,
    avoidStrategyFingerprints: [...strategyFingerprintHistory],
    successCriteria: successCriteriaByPhase[phase],
    stopConditions: [
      "Stop when progress stalls and no new evidence is produced.",
      "Stop immediately if auth or a manual prerequisite blocks safe progress.",
      ...(phaseStopConditionsByPhase[phase] ?? []),
    ],
    manualPrerequisiteState,
    strategyLabel: formatStatusLabel(phase),
  };
}

/**
 * Where each source-check phase starts (ADR 0041): the routes the last review
 * recorded, grouped by the kind the model gave each one. No phrase in the
 * learned notes and no rule-picked search keyword decides it; from there the
 * agent searches and moves around the site itself.
 */
export function deriveSourceDebugStartingUrls(
  target: JobDiscoveryTarget,
  instructionArtifact: SourceInstructionArtifact | null,
  phase: SourceDebugPhase,
): string[] {
  if (phase === "access_auth_probe") {
    return [target.startingUrl];
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(target.startingUrl);
  } catch {
    return [target.startingUrl];
  }
  const intelligence = instructionArtifact?.intelligence;
  const collection = intelligence?.collection;
  const routeAnchor =
    intelligence?.provider?.apiAvailability === "unavailable"
      ? null
      : targetUrl;
  const routes = [
    ...(collection?.startingRoutes ?? []),
    ...(collection?.searchRouteTemplates ?? []),
  ].flatMap((route) => {
    const url = canonicalizeRouteForReuse(route.url, routeAnchor);
    return url
      ? [{ url, kind: resolveRouteKindForReuse(url, route.kind) }]
      : [];
  });
  const ofKind = (...kinds: readonly string[]) =>
    routes
      .filter((route) => kinds.includes(route.kind))
      .map((route) => route.url);
  const collectionUrls = ofKind("collection");
  const searchUrls = ofKind("search");
  const landingUrls = ofKind("listing", "anchor");

  const preferredUrls =
    phase === "site_structure_mapping"
      ? [...collectionUrls, ...landingUrls, target.startingUrl, ...searchUrls]
      : phase === "search_filter_probe"
        ? searchUrls.length > 0
          ? [
              ...searchUrls,
              ...landingUrls,
              target.startingUrl,
              ...collectionUrls,
            ]
          : [...collectionUrls, ...landingUrls, target.startingUrl]
        : [
            ...collectionUrls,
            ...searchUrls,
            ...landingUrls,
            target.startingUrl,
          ];

  return uniqueStrings(preferredUrls);
}

export function classifySourceDebugAttemptOutcome(
  result: Awaited<
    ReturnType<NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>>
  >,
  phase: SourceDebugPhase,
): SourceDebugWorkerAttempt["outcome"] {
  // The agent's own typed ending comes first. Matching words in a warning
  // is how "no login required to view" became "Sign-in recommended".
  const { completionMode } = resolveSourceDebugCompletion(result);
  if (completionMode === "blocked_auth") {
    return "blocked_auth";
  }
  if (
    completionMode === "blocked_manual_step" ||
    completionMode === "blocked_site_protection"
  ) {
    return "blocked_manual_step";
  }
  if (phase === "replay_verification" && result.jobs.length === 0) {
    return "exhausted_no_progress";
  }
  if (
    completionMode === "structured_finish" &&
    !result.agentMetadata?.incomplete &&
    !result.warning
  ) {
    return "succeeded";
  }
  if (result.agentMetadata?.incomplete || completionMode !== "forced_finish") {
    return "partial";
  }

  const warning = result.warning ?? null;

  if (
    phase === "apply_path_validation" &&
    result.jobs.every((job) => job.applyPath === "unknown")
  ) {
    return warning ? "partial" : "exhausted_no_progress";
  }

  if (result.jobs.length === 0) {
    return "partial";
  }

  if (warning) {
    return "partial";
  }

  return "succeeded";
}

export function resolveSourceDebugCompletion(
  result: Awaited<
    ReturnType<NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>>
  >,
): {
  completionMode: SourceDebugPhaseCompletionMode;
  completionReason: string | null;
  phaseEvidence: SourceDebugPhaseEvidence | null;
} {
  const warning = result.warning ?? null;
  const metadata = result.agentMetadata;

  if (metadata?.phaseCompletionMode) {
    return {
      completionMode: metadata.phaseCompletionMode,
      completionReason: metadata.phaseCompletionReason ?? warning,
      phaseEvidence: metadata.phaseEvidence ?? null,
    };
  }

  const blocker = metadata?.accessBlockerReason;
  if (blocker) {
    return {
      completionMode:
        blocker === "site_protection"
          ? "blocked_site_protection"
          : blocker === "auth_required"
            ? "blocked_auth"
            : "blocked_manual_step",
      completionReason: metadata.phaseCompletionReason ?? warning,
      phaseEvidence: metadata.phaseEvidence ?? null,
    };
  }

  if (warning || metadata?.incomplete) {
    return {
      completionMode:
        result.jobs.length > 0
          ? "timed_out_with_partial_evidence"
          : "runtime_failed",
      completionReason: warning,
      phaseEvidence: metadata?.phaseEvidence ?? null,
    };
  }

  return {
    completionMode: "structured_finish",
    completionReason: null,
    phaseEvidence: metadata?.phaseEvidence ?? null,
  };
}

export function buildSourceDebugPhaseSummary(
  attempt: SourceDebugWorkerAttempt,
): SourceDebugPhaseSummary {
  return SourceDebugPhaseSummarySchema.parse({
    phase: attempt.phase,
    summary: attempt.resultSummary,
    completionMode: attempt.completionMode,
    completionReason: attempt.completionReason,
    confirmedFacts: attempt.confirmedFacts,
    blockerNotes: attempt.blockerSummary ? [attempt.blockerSummary] : [],
    nextRecommendedStrategies: attempt.nextRecommendedStrategies,
    avoidStrategyFingerprints: attempt.avoidStrategyFingerprints,
    producedAttemptIds: [attempt.id],
    timing: attempt.timing,
  });
}

export function getSourceDebugTargetJobCount(phase: SourceDebugPhase): number {
  switch (phase) {
    case "access_auth_probe":
      return 1;
    case "site_structure_mapping":
      return 3;
    case "search_filter_probe":
      return 1;
    case "job_detail_validation":
    case "apply_path_validation":
    case "replay_verification":
      return 2;
    default:
      return 1;
  }
}

export function resolveSourceDebugPhases(_input: {
  target: JobDiscoveryTarget;
  instructionArtifact: SourceInstructionArtifact | null;
}): SourceDebugPhase[] {
  void _input;

  // One learning run, then one short replay. Six separate phases meant six
  // agent runs re-learning the same site, six restatements of the same
  // findings, and a quarter of an hour per check. The agent is told the
  // whole goal and decides the order (ADR 0023); the replay proves the
  // guidance it wrote reaches jobs from scratch, which is what "validated"
  // means.
  return ["site_structure_mapping", "replay_verification"];
}

export function shouldFinishSourceDebugEarly(input: {
  attempts: readonly SourceDebugWorkerAttempt[];
  currentPhase: SourceDebugPhase;
}): boolean {
  if (input.currentPhase === "access_auth_probe") {
    return false;
  }

  const byPhase = new Map(
    input.attempts.map((attempt) => [attempt.phase, attempt]),
  );
  const accessAttempt = byPhase.get("access_auth_probe");
  const structureAttempt = byPhase.get("site_structure_mapping");
  const searchAttempt = byPhase.get("search_filter_probe");
  const detailAttempt = byPhase.get("job_detail_validation");

  const structureProven =
    structureAttempt?.outcome === "succeeded" ||
    structureAttempt?.completionMode === "forced_finish";
  const searchProven =
    searchAttempt?.outcome === "succeeded" ||
    searchAttempt?.completionMode === "forced_finish";
  const detailProven =
    detailAttempt?.outcome === "succeeded" ||
    detailAttempt?.completionMode === "forced_finish";

  // This helper only runs for job_detail_validation and apply_path_validation. For auth-restricted
  // sources, a blocking auth probe is enough to skip replay/apply once structure, search, and detail
  // are proven. For non-restricted sources, we only finish early after successful access plus apply proof.
  if (input.currentPhase === "job_detail_validation") {
    const accessBlockedByAuth =
      accessAttempt?.outcome === "blocked_auth" ||
      accessAttempt?.completionMode === "blocked_auth";
    if (!accessBlockedByAuth) {
      return false;
    }

    return structureProven && searchProven && detailProven;
  }

  return finishAfterReplayOrApply(input.currentPhase, byPhase, accessAttempt, {
    structureProven,
    searchProven,
    detailProven,
  });
}

function finishAfterReplayOrApply(
  currentPhase: SourceDebugPhase,
  byPhase: ReadonlyMap<SourceDebugPhase, SourceDebugWorkerAttempt>,
  accessAttempt: SourceDebugWorkerAttempt | undefined,
  {
    structureProven,
    searchProven,
    detailProven,
  }: {
    structureProven: boolean;
    searchProven: boolean;
    detailProven: boolean;
  },
): boolean {
  if (
    currentPhase !== "apply_path_validation" &&
    currentPhase !== "replay_verification"
  ) {
    return false;
  }

  const applyAttempt = byPhase.get("apply_path_validation");
  const applyProven = applyAttempt?.completionMode === "forced_finish";
  const replayAttempt = byPhase.get("replay_verification");
  const replayFailedWithoutNewEvidence =
    replayAttempt?.outcome === "exhausted_no_progress" ||
    replayAttempt?.completionMode === "timed_out_with_partial_evidence";

  if (!accessAttempt || accessAttempt.outcome !== "succeeded") {
    return false;
  }

  if (currentPhase === "replay_verification") {
    return (
      structureProven &&
      searchProven &&
      detailProven &&
      replayFailedWithoutNewEvidence
    );
  }

  return structureProven && searchProven && detailProven && applyProven;
}
