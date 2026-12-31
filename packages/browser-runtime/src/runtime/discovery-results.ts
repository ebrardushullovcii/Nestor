import {
  DiscoveryRunResultSchema,
  ParkedBrowserTabReferenceSchema,
  toJobSearchGoals,
  type DiscoveryRunResult,
  type JobSource,
} from "@nestor/contracts";
import { getAiProviderAccessFailure } from "@nestor/ai-providers";
import type { AgentConfig, AgentResult } from "./browser-agent";
import type { AgentDiscoveryOptions } from "../runtime-types";
import {
  buildQuerySummary,
  formatDiscoveryWarning,
} from "../playwright-browser-runtime-utils";

export function buildAgentDiscoveryConfig(
  source: JobSource,
  agentOptions: AgentDiscoveryOptions,
): AgentConfig {
  return {
    source,
    ...(agentOptions.companion ? { companion: agentOptions.companion } : {}),
    ...(agentOptions.requestedListing
      ? { requestedListing: agentOptions.requestedListing }
      : {}),
    ...(agentOptions.savedAnswers
      ? { savedAnswers: agentOptions.savedAnswers }
      : {}),
    ...(agentOptions.countryOptionFallbacks
      ? { countryOptionFallbacks: agentOptions.countryOptionFallbacks }
      : {}),
    ...(agentOptions.browserPermissions
      ? { browserPermissions: agentOptions.browserPermissions }
      : {}),
    ...(agentOptions.prepareBrowserCredentials
      ? {
          prepareBrowserCredentials: agentOptions.prepareBrowserCredentials,
        }
      : {}),
    ...(agentOptions.readIntendedAccountEmail
      ? { readIntendedAccountEmail: agentOptions.readIntendedAccountEmail }
      : {}),
    ...(agentOptions.readBrowserPermissions
      ? { readBrowserPermissions: agentOptions.readBrowserPermissions }
      : {}),
    ...(agentOptions.inventoryOnly ? { inventoryOnly: true } : {}),
    ...(agentOptions.lookupKnownUrls
      ? { lookupKnownUrls: agentOptions.lookupKnownUrls }
      : {}),
    ...(agentOptions.sourceCatalog
      ? {
          sourceCatalog: agentOptions.sourceCatalog,
          sourceCatalogComplete: agentOptions.sourceCatalogComplete === true,
        }
      : {}),
    ...(agentOptions.retainAllFound ? { retainAllFound: true } : {}),
    ...(agentOptions.resumeCheckpoint
      ? { resumeCheckpoint: agentOptions.resumeCheckpoint }
      : {}),
    ...(agentOptions.onCheckpoint
      ? { onCheckpoint: agentOptions.onCheckpoint }
      : {}),
    targetJobCount: agentOptions.targetJobCount,
    userProfile: agentOptions.userProfile,
    searchPreferences: toJobSearchGoals(agentOptions.searchPreferences),
    startingUrls: agentOptions.startingUrls,
    navigationPolicy: {
      allowedHostnames: agentOptions.navigationHostnames,
      allowSubdomains: true,
    },
    promptContext: {
      siteLabel: agentOptions.siteLabel,
      ...(agentOptions.searchMode
        ? { searchMode: agentOptions.searchMode }
        : {}),
      ...(agentOptions.searchRequest
        ? { searchRequest: agentOptions.searchRequest }
        : {}),
      ...(agentOptions.searchGuidance
        ? { searchGuidance: agentOptions.searchGuidance }
        : {}),
      ...(agentOptions.siteInstructions
        ? { siteInstructions: agentOptions.siteInstructions }
        : {}),
      ...(agentOptions.toolUsageNotes
        ? { toolUsageNotes: agentOptions.toolUsageNotes }
        : {}),
      ...(agentOptions.taskPacket
        ? { taskPacket: agentOptions.taskPacket }
        : {}),
    },
  };
}

export function buildMissingJobExtractorDiscoveryResult(
  source: JobSource,
  startedAt: string,
  agentOptions: AgentDiscoveryOptions,
): DiscoveryRunResult {
  return DiscoveryRunResultSchema.parse({
    source,
    startedAt,
    completedAt: new Date().toISOString(),
    querySummary: buildQuerySummary(
      agentOptions.searchPreferences.targetRoles,
      agentOptions.searchPreferences.locations,
      agentOptions.siteLabel,
    ),
    warning: "No job extractor configured. Cannot run agent discovery.",
    inventoryCompleteness: "unknown",
    jobs: [],
  });
}

export function buildAgentDiscoveryResult(input: {
  source: JobSource;
  startedAt: string;
  agentOptions: AgentDiscoveryOptions;
  result: AgentResult;
  parkedTabTitle?: string | null;
}): DiscoveryRunResult {
  const { source, startedAt, agentOptions, result } = input;
  const trimmedTitle = input.parkedTabTitle?.trim() || null;
  const parkedTabCandidate = result.parkedPageUrl
    ? ParkedBrowserTabReferenceSchema.safeParse({
        tabId: null,
        url: result.parkedPageUrl,
        title: trimmedTitle ? trimmedTitle.slice(0, 240) : null,
      })
    : null;
  return DiscoveryRunResultSchema.parse({
    source,
    startedAt,
    completedAt: new Date().toISOString(),
    querySummary: buildQuerySummary(
      agentOptions.searchPreferences.targetRoles,
      agentOptions.searchPreferences.locations,
      agentOptions.siteLabel,
    ),
    // Never states a SAVED count for board searches; single-job listing
    // verification uses single-posting copy rather than search-stage text.
    warning: formatDiscoveryWarning({
      requestedListing: Boolean(agentOptions.requestedListing),
      incomplete: Boolean(result.incomplete),
      jobsReadCount: result.jobs.length,
      accessBlockerReason: result.accessBlockerReason ?? null,
      warning: result.warning ?? null,
      error: result.error ?? null,
    }),
    inventoryCompleteness: "partial",
    jobs: result.jobs,
    agentMetadata: {
      steps: result.steps,
      incomplete: result.incomplete ?? false,
      transcriptMessageCount: result.transcriptMessageCount,
      reviewTranscript: result.reviewTranscript ?? [],
      compactionState: result.compactionState ?? null,
      compactionUsedFallbackTrigger:
        result.compactionUsedFallbackTrigger ?? false,
      phaseCompletionMode: result.phaseCompletionMode ?? null,
      phaseCompletionReason: result.phaseCompletionReason ?? null,
      listingIndexUrl: result.listingIndexUrl,
      coveredPageUrls: result.coveredPageUrls,
      deferredListingPageUrls: result.deferredListingPageUrls,
      duplicateListingPageUrls: result.duplicateListingPageUrls,
      duplicateListings: result.duplicateListings,
      unreadableListings: result.unreadableListings,
      ...(result.pagesCovered !== undefined
        ? { pagesCovered: result.pagesCovered }
        : {}),
      ...(result.outsideWindowCount !== undefined
        ? { outsideWindowCount: result.outsideWindowCount }
        : {}),
      ...(result.stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
      phaseEvidence: result.phaseEvidence ?? null,
      debugFindings: result.debugFindings ?? null,
      accessBlockerReason: result.accessBlockerReason ?? null,
      parkedTab: parkedTabCandidate?.success ? parkedTabCandidate.data : null,
    },
  });
}

export function isAgentDiscoveryAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    Boolean(signal?.aborted)
  );
}

export function buildAgentDiscoveryFailureResult(input: {
  source: JobSource;
  startedAt: string;
  agentOptions: AgentDiscoveryOptions;
  error: unknown;
}): DiscoveryRunResult {
  const { source, startedAt, agentOptions, error } = input;
  const detail =
    error instanceof Error
      ? error.message
      : "Unknown error during agent discovery";
  // The AI account refusing the request is a step only the person can
  // take (Needs you carries the service's own words and link).
  const accessFailure = getAiProviderAccessFailure(error);

  return DiscoveryRunResultSchema.parse({
    source,
    startedAt,
    completedAt: new Date().toISOString(),
    querySummary: buildQuerySummary(
      agentOptions.searchPreferences.targetRoles,
      agentOptions.searchPreferences.locations,
      agentOptions.siteLabel,
    ),
    warning: accessFailure
      ? accessFailure.message
      : /Close a browser tab before opening another/i.test(detail)
        ? "The browser tab limit is reached. Close finished tabs, then run this search again."
        : `Agent discovery failed: ${detail}`,
    inventoryCompleteness: "unknown",
    jobs: [],
    agentMetadata: null,
  });
}
