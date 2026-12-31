import {
  BrowserVisualSnapshotRefSchema,
  BrowserVisualSnapshotRequestSchema,
  BrowserSessionStateSchema,
  DiscoveryRunResultSchema,
  JobPostingSchema,
  type BrowserSessionState,
  type JobSource,
} from "@nestor/contracts";
import type {
  BrowserSessionRuntime,
  CatalogBrowserSessionRuntimeSeed,
  ExecuteApplicationFlowInput,
  ExecuteEasyApplyInput,
} from "./runtime-types";
import { createInconclusiveSourceAccessProbeResult } from "./source-access-probe";
import {
  buildDiscoveryQuerySummary,
  buildSessionBlockedResult,
  cloneValue,
} from "./catalog-runtime-utils";
import {
  filterCatalogDiscoveryJobs,
  filterCatalogAgentDiscoveryJobs,
  getStartingUrl,
} from "./catalog/discovery-filters";
import { executeCatalogApplicationFlow } from "./catalog/application-flow";

let catalogVisualSnapshotSequence = 0;

export function createCatalogBrowserSessionRuntime(
  seed: CatalogBrowserSessionRuntimeSeed,
): BrowserSessionRuntime {
  const initialSessions = new Map(
    seed.sessions.map((session) => [
      session.source,
      BrowserSessionStateSchema.parse(cloneValue(session)),
    ]),
  );
  const sessions = new Map(initialSessions);
  const catalog = JobPostingSchema.array().parse(cloneValue(seed.catalog));

  function getSession(source: JobSource): BrowserSessionState {
    const session = sessions.get(source);

    if (session) {
      return cloneValue(session);
    }

    return BrowserSessionStateSchema.parse({
      source,
      status: "unknown",
      label: "Session status unavailable",
      detail:
        "No browser runtime session has been configured for this source yet.",
      lastCheckedAt: new Date(0).toISOString(),
    });
  }

  const listCatalogJobs = (source: JobSource) =>
    catalog
      .filter((job) => job.source === source)
      .map((job) => cloneValue(job));

  return {
    getSessionState(source) {
      return Promise.resolve(getSession(source));
    },
    openSession(source, options) {
      void options;

      const reopenedSession = cloneValue(
        initialSessions.get(source) ??
          BrowserSessionStateSchema.parse({
            source,
            status: "unknown",
            driver: "catalog_seed",
            label: "Browser session unavailable",
            detail:
              "No browser runtime session has been configured for this source yet.",
            lastCheckedAt: new Date().toISOString(),
          }),
      );
      sessions.set(source, reopenedSession);
      return Promise.resolve(reopenedSession);
    },
    closeSession(source) {
      const closedState = BrowserSessionStateSchema.parse({
        source,
        status: "unknown",
        driver: "catalog_seed",
        label: "Browser session closed",
        detail:
          "The browser session is closed. It will reopen when the next run starts.",
        lastCheckedAt: new Date().toISOString(),
      });
      sessions.set(source, closedState);
      return Promise.resolve(closedState);
    },
    inspectSourceAccess(source, input) {
      void source;
      return Promise.resolve(createInconclusiveSourceAccessProbeResult(input));
    },
    runDiscovery(source, searchPreferences) {
      const session = getSession(source);

      if (session.status !== "ready") {
        return Promise.reject(buildSessionBlockedResult(session));
      }

      const startedAt = new Date().toISOString();
      const filteredJobs = filterCatalogDiscoveryJobs(
        listCatalogJobs(source),
        searchPreferences,
      );

      return Promise.resolve(
        DiscoveryRunResultSchema.parse({
          source,
          startedAt,
          completedAt: new Date().toISOString(),
          querySummary: buildDiscoveryQuerySummary(searchPreferences),
          warning:
            filteredJobs.length === 0
              ? "No supported listings matched the current preferences in the configured discovery target."
              : null,
          inventoryCompleteness: "complete",
          jobs: filteredJobs,
        }),
      );
    },
    executeEasyApply(source, input: ExecuteEasyApplyInput) {
      const session = getSession(source);

      if (session.status !== "ready") {
        return Promise.reject(buildSessionBlockedResult(session));
      }

      return Promise.resolve(executeCatalogApplicationFlow(input));
    },
    executeApplicationFlow(
      source,
      input: ExecuteApplicationFlowInput,
      options,
    ) {
      options?.signal?.throwIfAborted();
      const session = getSession(source);

      if (session.status !== "ready") {
        return Promise.reject(buildSessionBlockedResult(session));
      }

      return Promise.resolve(executeCatalogApplicationFlow(input));
    },
    captureVisualSnapshot(source, request) {
      const normalizedRequest =
        BrowserVisualSnapshotRequestSchema.parse(request);
      const now = new Date().toISOString();
      catalogVisualSnapshotSequence += 1;

      return Promise.resolve(
        BrowserVisualSnapshotRefSchema.parse({
          id: `visual_snapshot_catalog_${now.replace(/[^0-9]/g, "")}_${catalogVisualSnapshotSequence}`,
          capturedAt: now,
          url: null,
          pageTitle: null,
          mode: normalizedRequest.mode,
          purpose: normalizedRequest.purpose,
          label: normalizedRequest.label,
          region: normalizedRequest.region,
          viewport: null,
          mimeType: "image/png",
          dataUrl: null,
          storagePath: null,
          retention: {
            ...normalizedRequest.retention,
            retention: "temporary",
            reason: `${normalizedRequest.retention.reason} Catalog runtime does not capture screenshots for ${source}.`,
          },
          warnings: [
            "Catalog browser runtime does not provide visual screenshot capture.",
          ],
        }),
      );
    },
    runAgentDiscovery(source, options) {
      const session = getSession(source);

      if (!options.skipSessionValidation && session.status !== "ready") {
        return Promise.reject(buildSessionBlockedResult(session));
      }

      const startingUrl = getStartingUrl(options);
      options.onProgress?.({
        currentUrl: startingUrl,
        jobsFound: 0,
        stepCount: 1,
        currentAction: "navigate",
        targetId: null,
        adapterKind: source,
      });
      const filteredJobs = filterCatalogAgentDiscoveryJobs(
        listCatalogJobs(source),
        options,
      );
      options.onProgress?.({
        currentUrl: startingUrl,
        jobsFound: filteredJobs.length,
        stepCount: 2,
        currentAction: "extract_jobs",
        targetId: null,
        adapterKind: source,
      });

      return Promise.resolve(
        DiscoveryRunResultSchema.parse({
          source,
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          querySummary: `${options.searchPreferences.targetRoles.join(", ") || "all roles"} | ${options.searchPreferences.locations.join(", ") || "all locations"} | ${options.siteLabel}`,
          warning:
            filteredJobs.length === 0
              ? `No catalog jobs matched the current ${options.siteLabel} target.`
              : null,
          inventoryCompleteness: "partial",
          jobs: filteredJobs,
          agentMetadata: {
            steps: 2,
            incomplete: false,
            transcriptMessageCount: 0,
            reviewTranscript: [],
            compactionState: null,
            phaseCompletionMode: null,
            phaseCompletionReason: null,
            phaseEvidence: null,
            debugFindings: null,
          },
        }),
      );
    },
  };
}
