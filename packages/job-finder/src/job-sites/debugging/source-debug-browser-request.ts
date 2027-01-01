import { composeSourceDebugInstructions } from "./source-debug-instructions";
import type { SourceDebugPhasePorts } from "./source-debug-run-state";
import {
  type SourceDebugPhase,
  intendedAccountEmail,
  browserAgentPermissionsOf,
} from "@nestor/contracts";
import {
  buildSourceDebugPhasePacket,
  deriveSourceDebugStartingUrls,
  getSourceDebugTargetJobCount,
} from "./workspace-source-debug-helpers";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  discoveryAdapters,
  DEFAULT_ROLE,
} from "../../shared/workspace-defaults";
import { formatStatusLabel } from "../instructions/source-instruction-filtering";

export function prepareSourceDebugPhase(
  {
    state,
    route,
    history,
    sourceDebugPhases,
  }: Pick<
    SourceDebugPhasePorts,
    "state" | "route" | "history" | "sourceDebugPhases"
  >,
  phase: SourceDebugPhase,
  index: number,
) {
  const {
    normalizedTarget,
    adapterKind,
    reviewInstructionArtifact,
    preservedRouteHintArtifact,
  } = route;
  const { strategyFingerprints } = history;
  const phasePacket = buildSourceDebugPhasePacket(
    phase,
    state.run.phaseSummaries,
    strategyFingerprints,
    state.run.manualPrerequisiteSummary,
  );
  const strategyFingerprint = `${phase}:${adapterKind}:${phasePacket.strategyLabel?.toLowerCase() ?? "default"}`;
  strategyFingerprints.push(strategyFingerprint);
  const phaseInstructionArtifact =
    phase === "replay_verification"
      ? (reviewInstructionArtifact ?? state.synthesizedInstruction)
      : null;
  const phaseStartingUrlArtifact =
    reviewInstructionArtifact ?? state.synthesizedInstruction;
  const nextPhase = sourceDebugPhases[index + 1] ?? null;
  const currentRouteHintStartingUrls = deriveSourceDebugStartingUrls(
    normalizedTarget,
    phaseStartingUrlArtifact,
    phase,
  );
  const currentRunHasDistinctRouteHint = currentRouteHintStartingUrls.some(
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
      ? [...currentRouteHintStartingUrls, ...preservedRouteHintStartingUrls]
      : [...preservedRouteHintStartingUrls, ...currentRouteHintStartingUrls],
  ).filter(Boolean);
  return {
    phasePacket,
    strategyFingerprint,
    phaseInstructionArtifact,
    phaseStartingUrls,
    nextPhase,
  };
}

export function sourceDebugBrowserRequest(
  {
    ctx,
    state,
    route,
    targetUrl,
    executionSignal,
    profile,
    searchPreferences,
  }: Pick<
    SourceDebugPhasePorts,
    | "ctx"
    | "state"
    | "route"
    | "targetUrl"
    | "executionSignal"
    | "profile"
    | "searchPreferences"
  >,
  {
    phase,
    phasePacket,
    phaseInstructionArtifact,
    phaseStartingUrls,
  }: Pick<
    ReturnType<typeof prepareSourceDebugPhase>,
    "phasePacket" | "phaseInstructionArtifact" | "phaseStartingUrls"
  > & { phase: SourceDebugPhase },
) {
  const { normalizedTarget, adapterKind } = route;
  const adapter = discoveryAdapters[adapterKind];
  return {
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
    siteInstructions: composeSourceDebugInstructions({
      target: normalizedTarget,
      adapter,
      phase,
      instructionArtifact: phaseInstructionArtifact,
      phasePacket,
    }),
    toolUsageNotes: uniqueStrings([
      ...adapter.toolUsageNotes,
      "Prefer concise, high-confidence evidence over broad exploration.",
      "Stop when the phase goal has been proven or blocked.",
      ...(state.providerApiFailure
        ? [
            `The public provider API at ${state.providerApiFailure.missingApiUrl} returned HTTP ${state.providerApiFailure.httpStatus}.`,
          ]
        : []),
    ]),
    taskPacket: phasePacket,
    relevantUrlSubstrings: adapter.relevantUrlSubstrings,
    skipSessionValidation: true,
    aiClient: ctx.aiClient,
    signal: executionSignal,
  };
}
