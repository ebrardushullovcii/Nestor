import { describe, expect, test } from "vitest";

import {
  DiscoveryRunResultSchema,
  SourceDebugWorkerAttemptSchema,
  type JobDiscoveryTarget,
} from "@nestor/contracts";

import { createSourceInstructionArtifact } from "../test-fixtures";
import {
  buildSourceDebugPhasePacket,
  deriveSourceDebugStartingUrls,
  classifySourceDebugAttemptOutcome,
  resolveSourceDebugCompletion,
  resolveSourceDebugPhases,
  shouldFinishSourceDebugEarly,
} from "./workspace-source-debug-helpers";

test("the replay packet asks for extraction proof and a posting detail before finish", () => {
  const packet = buildSourceDebugPhasePacket(
    "replay_verification",
    [],
    [],
    null,
  );
  expect(packet.phaseGoal).toContain("draft guidance");
  expect(packet.successCriteria).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/job listings/i),
      expect.stringMatching(
        /posting samples with extract_jobs.*save_jobs_from_data.*observed API data/i,
      ),
      expect.stringMatching(
        /open a posting detail page.*before calling finish/i,
      ),
    ]),
  );
});

test("uses the typed security blocker when a browser check has no completion mode", () => {
  const result = DiscoveryRunResultSchema.parse({
    source: "target_site",
    startedAt: "2026-12-01T00:00:00.000Z",
    completedAt: "2026-12-01T00:00:01.000Z",
    querySummary: "Access check",
    warning: "Cloudflare verification interrupted the login attempt.",
    agentMetadata: {
      accessBlockerReason: "site_protection",
    },
  });
  expect(resolveSourceDebugCompletion(result).completionMode).toBe(
    "blocked_site_protection",
  );
  expect(
    classifySourceDebugAttemptOutcome(result, "site_structure_mapping"),
  ).toBe("blocked_manual_step");
});

test("drives early debug completion from structured auth attempt state rather than warning text keywords", () => {
  const baseAttempt = (
    phase:
      | "access_auth_probe"
      | "site_structure_mapping"
      | "search_filter_probe"
      | "job_detail_validation",
    overrides: Record<string, unknown> = {},
  ) =>
    SourceDebugWorkerAttemptSchema.parse({
      id: `attempt_${phase}`,
      runId: "run_1",
      targetId: "site_1",
      phase,
      startedAt: "2026-12-01T00:00:00.000Z",
      completedAt: "2026-12-01T00:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: phase,
      strategyFingerprint: phase,
      resultSummary: "Completed phase.",
      ...overrides,
    });

  // Prose mentioning "login required" on a succeeded probe does NOT trigger early auth finish.
  expect(
    shouldFinishSourceDebugEarly({
      currentPhase: "job_detail_validation",
      attempts: [
        baseAttempt("access_auth_probe", {
          outcome: "succeeded",
          completionMode: "structured_finish",
          blockerSummary: "No login required to browse public jobs.",
        }),
        baseAttempt("site_structure_mapping"),
        baseAttempt("search_filter_probe"),
        baseAttempt("job_detail_validation"),
      ],
    }),
  ).toBe(false);

  // Structured blocked_auth outcome DOES allow early finish after detail validation.
  expect(
    shouldFinishSourceDebugEarly({
      currentPhase: "job_detail_validation",
      attempts: [
        baseAttempt("access_auth_probe", {
          outcome: "blocked_auth",
          completionMode: "blocked_auth",
          blockerSummary: "Account wall blocks full apply inspection.",
        }),
        baseAttempt("site_structure_mapping"),
        baseAttempt("search_filter_probe"),
        baseAttempt("job_detail_validation"),
      ],
    }),
  ).toBe(true);
});

function createTarget(
  overrides: Partial<JobDiscoveryTarget> = {},
): JobDiscoveryTarget {
  return {
    id: "unknown_careers",
    label: "Unknown Careers",
    startingUrl: "https://example.com/careers",
    enabled: true,
    adapterKind: "auto",
    customInstructions: null,
    instructionStatus: "missing",
    validatedInstructionId: null,
    draftInstructionId: null,
    lastDebugRunId: null,
    lastVerifiedAt: null,
    staleReason: null,
    ...overrides,
  };
}

function createUnknownCareersTarget(): JobDiscoveryTarget {
  return createTarget();
}

function createSearchSurfaceTarget(): JobDiscoveryTarget {
  return createTarget({
    id: "linkedin_default",
    label: "LinkedIn Jobs",
    startingUrl: "https://www.linkedin.com/feed/",
  });
}

function createPublicProviderTarget(): JobDiscoveryTarget {
  return createTarget({
    id: "greenhouse_remote",
    label: "Remote Greenhouse",
    startingUrl: "https://job-boards.greenhouse.io/remote",
  });
}

type RouteKind =
  | "anchor"
  | "listing"
  | "search"
  | "detail"
  | "apply"
  | "collection";

function artifactWithRoutes(
  target: JobDiscoveryTarget,
  routes: {
    startingRoutes?: ReadonlyArray<{ url: string; kind: RouteKind }>;
    searchRouteTemplates?: ReadonlyArray<{ url: string; kind: RouteKind }>;
  },
) {
  const toRoute = (route: { url: string; kind: RouteKind }) => ({
    ...route,
    label: "Route the review recorded",
    confidence: 0.8,
  });
  return createSourceInstructionArtifact({
    id: `instruction_${target.id}`,
    targetId: target.id,
    status: "draft",
    createdAt: "2026-10-03T10:00:00.000Z",
    updatedAt: "2026-10-03T10:01:00.000Z",
    acceptedAt: null,
    basedOnRunId: `debug_run_${target.id}`,
    basedOnAttemptIds: [],
    notes: null,
    navigationGuidance: [],
    searchGuidance: [],
    detailGuidance: [],
    applyGuidance: [],
    warnings: [],
    versionInfo: {
      promptProfileVersion: "v1",
      toolsetVersion: "v1",
      adapterVersion: "v1",
      appSchemaVersion: "v1",
    },
    verification: null,
    intelligence: {
      provider: null,
      collection: {
        preferredMethod: "listing_route",
        rankedMethods: ["listing_route", "fallback_search"],
        startingRoutes: (routes.startingRoutes ?? []).map(toRoute),
        searchRouteTemplates: (routes.searchRouteTemplates ?? []).map(toRoute),
        detailRoutePatterns: [],
        listingMarkers: [],
      },
      apply: {
        applyPath: "unknown",
        authMarkers: [],
        consentMarkers: [],
        questionSurfaceHints: [],
        resumeUploadHints: [],
      },
      reliability: {
        selectorFingerprints: [],
        stableControlNames: [],
        failureFingerprints: [],
        verifiedAt: null,
        freshnessNotes: [],
      },
      overrides: {
        forceMethod: null,
        deniedRoutePatterns: [],
        extraStartingRoutes: [],
      },
    },
  });
}

describe("deriveSourceDebugStartingUrls", () => {
  test("starts from the routes the review recorded, by the kind it gave them (ADR 0041)", () => {
    const target = createSearchSurfaceTarget();
    const artifact = artifactWithRoutes(target, {
      startingRoutes: [
        {
          url: "https://www.linkedin.com/jobs/collections/recommended/",
          kind: "collection",
        },
      ],
      searchRouteTemplates: [
        { url: "https://www.linkedin.com/jobs/search/", kind: "search" },
      ],
    });

    expect(
      deriveSourceDebugStartingUrls(target, artifact, "search_filter_probe"),
    ).toEqual([
      "https://www.linkedin.com/jobs/search/",
      "https://www.linkedin.com/feed/",
      "https://www.linkedin.com/jobs/collections/recommended/",
    ]);
    expect(
      deriveSourceDebugStartingUrls(target, artifact, "site_structure_mapping"),
    ).toEqual([
      "https://www.linkedin.com/jobs/collections/recommended/",
      "https://www.linkedin.com/feed/",
      "https://www.linkedin.com/jobs/search/",
    ]);
  });

  test("drops broken, detail and apply routes and cleans selection params", () => {
    const target = createUnknownCareersTarget();
    const artifact = artifactWithRoutes(target, {
      startingRoutes: [
        {
          url: "https://example.com/jobs/search?selectedJobId=456",
          kind: "search",
        },
        { url: "https://example.com/404", kind: "listing" },
        { url: "https://example.com/jobs/view/123", kind: "detail" },
        { url: "https://example.com/apply/123", kind: "apply" },
        { url: "https://example.com/vacancies", kind: "listing" },
      ],
    });

    expect(
      deriveSourceDebugStartingUrls(target, artifact, "search_filter_probe"),
    ).toEqual([
      "https://example.com/jobs/search",
      "https://example.com/vacancies",
      "https://example.com/careers",
    ]);
  });

  test("the model's kind stands over what the address looks like", () => {
    const target = createUnknownCareersTarget();
    const artifact = artifactWithRoutes(target, {
      startingRoutes: [
        { url: "https://example.com/jobs/search", kind: "listing" },
      ],
    });

    // Called a listing by the review, it is not tried as a search route.
    expect(
      deriveSourceDebugStartingUrls(target, artifact, "search_filter_probe"),
    ).toEqual([
      "https://example.com/jobs/search",
      "https://example.com/careers",
    ]);
  });

  test("no search address is built from the person's goals", () => {
    const target = createTarget({
      id: "kosovajob",
      label: "KosovaJob",
      startingUrl: "https://kosovajob.com/",
    });
    const artifact = artifactWithRoutes(target, {
      startingRoutes: [{ url: "https://kosovajob.com/jobs", kind: "listing" }],
    });

    expect(
      deriveSourceDebugStartingUrls(target, artifact, "search_filter_probe"),
    ).toEqual(["https://kosovajob.com/jobs", "https://kosovajob.com/"]);
  });

  test("keeps complete browser fallback coverage when a public provider API is unavailable at runtime", () => {
    expect(
      resolveSourceDebugPhases({
        target: createPublicProviderTarget(),
        instructionArtifact: null,
      }),
    ).toEqual(["site_structure_mapping", "replay_verification"]);
  });

  test("falls back to inferred intelligence when persisted intelligence is malformed", () => {
    const instructionArtifact = createSourceInstructionArtifact({
      id: "instruction_malformed_intelligence",
      targetId: createPublicProviderTarget().id,
      status: "draft",
      createdAt: "2026-04-24T00:00:00.000Z",
      updatedAt: "2026-04-24T00:01:00.000Z",
      acceptedAt: null,
      basedOnRunId: "debug_run_malformed_intelligence",
      basedOnAttemptIds: ["debug_attempt_malformed_intelligence"],
      notes: null,
      navigationGuidance: [],
      searchGuidance: [],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      versionInfo: {
        promptProfileVersion: "v1",
        toolsetVersion: "v1",
        adapterVersion: "v1",
        appSchemaVersion: "v1",
      },
      verification: null,
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "listing_route",
          rankedMethods: ["listing_route", "careers_page", "fallback_search"],
          startingRoutes: [],
          searchRouteTemplates: [],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown",
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
    });
    // Simulate malformed persisted intelligence while keeping the rest of the artifact intact.
    (instructionArtifact as unknown as { intelligence: unknown }).intelligence =
      {
        bad: true,
      };

    expect(
      resolveSourceDebugPhases({
        target: createPublicProviderTarget(),
        instructionArtifact,
      }),
    ).toEqual(["site_structure_mapping", "replay_verification"]);
  });
});
