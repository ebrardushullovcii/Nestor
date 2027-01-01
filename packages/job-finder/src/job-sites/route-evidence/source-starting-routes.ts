import type { BuildSourceIntelligenceInput } from "../instructions/source-intelligence-input";
import type {
  SourceDebugWorkerAttempt,
  SourceIntelligenceArtifact,
} from "@nestor/contracts";
import {
  uniqueRoutes,
  canonicalizeRouteForReuse,
  shouldKeepRouteForReuse,
  type ReusableRouteKind,
  resolveRouteKindForReuse,
} from "./source-route-reuse";
import { extractSameHostUrls } from "./source-observed-urls";
import { inferObservedRouteKindFromContext } from "./source-observed-route-kind";

type StartingRouteEvidence = {
  input: BuildSourceIntelligenceInput;
  orderedAttempts: readonly SourceDebugWorkerAttempt[];
  discoveredUrls: readonly string[];
  anchorUrl: URL | null;
  provider: SourceIntelligenceArtifact["provider"];
  apiUnavailable: boolean;
  passedReplayAttempt: SourceDebugWorkerAttempt | undefined;
  detailRoutePatterns: SourceIntelligenceArtifact["collection"]["detailRoutePatterns"];
};

function listingRoutesFromAttempts({
  apiUnavailable,
  passedReplayAttempt,
  orderedAttempts,
  input,
}: StartingRouteEvidence) {
  // A page that supplied postings can be reused even if the browser followed
  // a link or redirect to a different host. URLs mentioned in prose still
  // follow the existing same-host route rules.
  const observedListingUrls = apiUnavailable
    ? [
        ...(passedReplayAttempt?.phaseEvidence?.listingPageUrls ?? []),
        ...orderedAttempts.flatMap((attempt) =>
          attempt.outcome === "succeeded"
            ? (attempt.phaseEvidence?.listingPageUrls ?? [])
            : [],
        ),
      ]
    : [];
  const observedListingRoutes = uniqueRoutes(
    observedListingUrls.flatMap((value) => {
      const url = canonicalizeRouteForReuse(value, null);
      return url &&
        shouldKeepRouteForReuse({
          url,
          kind: "listing",
          targetStartingUrl: input.target.startingUrl,
        })
        ? [
            {
              url,
              kind: "listing",
              label: "Observed listing route",
              confidence: 0.9,
            },
          ]
        : [];
    }),
  );
  return observedListingRoutes;
}

function indexObservedRouteKinds(
  {
    input,
    orderedAttempts,
    anchorUrl,
    detailRoutePatterns,
  }: StartingRouteEvidence,
  existingRouteKinds: Map<string, ReusableRouteKind>,
) {
  // Prefer observed attempt phase/context and detailRoutePatterns over URL-keyword heuristics.
  const observedUrlEntries: Array<{
    url: string;
    attemptPhase: SourceDebugWorkerAttempt["phase"];
    contextLine?: string;
  }> = [];
  for (const attempt of orderedAttempts) {
    for (const fact of attempt.confirmedFacts) {
      for (const url of extractSameHostUrls(input.target, [fact])) {
        observedUrlEntries.push({
          url,
          attemptPhase: attempt.phase,
          contextLine: fact,
        });
      }
    }
    for (const signal of attempt.phaseEvidence?.routeSignals ?? []) {
      for (const url of extractSameHostUrls(input.target, [signal])) {
        observedUrlEntries.push({
          url,
          attemptPhase: attempt.phase,
        });
      }
    }
  }
  const observedRouteKindByUrl = new Map<string, ReusableRouteKind>();
  for (const entry of observedUrlEntries) {
    const normalizedUrl = canonicalizeRouteForReuse(entry.url, anchorUrl);
    if (!normalizedUrl) {
      continue;
    }
    const observedKind = inferObservedRouteKindFromContext({
      url: normalizedUrl,
      targetStartingUrl: input.target.startingUrl,
      attemptPhase: entry.attemptPhase,
      ...(entry.contextLine ? { contextLine: entry.contextLine } : {}),
      existingRouteKinds,
      detailRoutePatterns,
    });
    if (observedKind) {
      observedRouteKindByUrl.set(normalizedUrl, observedKind);
    }
  }
  return observedRouteKindByUrl;
}

export function buildStartingRoutes(evidence: StartingRouteEvidence) {
  const {
    input,
    discoveredUrls,
    anchorUrl,
    provider,
    apiUnavailable,
    passedReplayAttempt,
    detailRoutePatterns,
  } = evidence;
  const observedListingRoutes = listingRoutesFromAttempts(evidence);
  const routeAnchor = apiUnavailable ? null : anchorUrl;
  const existingRouteKinds = new Map<string, ReusableRouteKind>();
  for (const route of input.currentArtifact?.intelligence.collection
    .startingRoutes ?? []) {
    const normalizedUrl = canonicalizeRouteForReuse(route.url, routeAnchor);
    if (normalizedUrl) {
      existingRouteKinds.set(normalizedUrl, route.kind);
    }
  }

  const observedRouteKindByUrl = indexObservedRouteKinds(
    evidence,
    existingRouteKinds,
  );

  const { normalizedStartingUrl, startingUrlPreferredKind } =
    preferredKindForStartingRoute(
      input,
      anchorUrl,
      observedRouteKindByUrl,
      existingRouteKinds,
    );

  const missingProviderRoute = provider?.publicApiUrlTemplate
    ? canonicalizeRouteForReuse(provider.publicApiUrlTemplate, null)
    : null;
  const replayListingUrls =
    passedReplayAttempt?.phaseEvidence?.listingPageUrls ?? [];
  const replayUsedDifferentEntry =
    apiUnavailable &&
    normalizedStartingUrl !== null &&
    replayListingUrls.length > 0 &&
    !replayListingUrls.some(
      (url) =>
        canonicalizeRouteForReuse(url, anchorUrl) === normalizedStartingUrl,
    ) &&
    observedListingRoutes.length > 0;
  const startingRoutes = uniqueRoutes([
    ...observedListingRoutes,
    {
      url: input.target.startingUrl,
      label: "Starting URL",
      kind: resolveRouteKindForReuse(
        input.target.startingUrl,
        startingUrlPreferredKind,
      ),
      confidence: 0.6,
    },
    ...(
      input.currentArtifact?.intelligence.collection.startingRoutes ?? []
    ).flatMap((route) => {
      const normalizedUrl = canonicalizeRouteForReuse(route.url, routeAnchor);
      if (!normalizedUrl) {
        return [];
      }

      const preferredKind =
        observedRouteKindByUrl.get(normalizedUrl) ?? route.kind;
      const normalizedKind = resolveRouteKindForReuse(
        normalizedUrl,
        preferredKind,
      );
      return shouldKeepRouteForReuse({
        url: normalizedUrl,
        kind: normalizedKind,
        targetStartingUrl: input.target.startingUrl,
      })
        ? [{ ...route, url: normalizedUrl, kind: normalizedKind }]
        : [];
    }),
    ...discoveredUrls.flatMap((url) => {
      const normalizedUrl = canonicalizeRouteForReuse(url, anchorUrl);
      if (!normalizedUrl) {
        return [];
      }

      const preferredKind =
        observedRouteKindByUrl.get(normalizedUrl) ??
        inferObservedRouteKindFromContext({
          url: normalizedUrl,
          targetStartingUrl: input.target.startingUrl,
          existingRouteKinds,
          detailRoutePatterns,
        });
      const kind = resolveRouteKindForReuse(normalizedUrl, preferredKind);
      return shouldKeepRouteForReuse({
        url: normalizedUrl,
        kind,
        targetStartingUrl: input.target.startingUrl,
      })
        ? [
            {
              url: normalizedUrl,
              label: "Observed route",
              kind,
              confidence: 0.84,
            },
          ]
        : [];
    }),
  ]).filter((route) => {
    if (!apiUnavailable) return true;
    const url = canonicalizeRouteForReuse(route.url, null);
    return (
      (missingProviderRoute === null || url !== missingProviderRoute) &&
      (!replayUsedDifferentEntry || url !== normalizedStartingUrl)
    );
  });
  return startingRoutes;
}

function preferredKindForStartingRoute(
  input: BuildSourceIntelligenceInput,
  anchorUrl: URL | null,
  observedRouteKindByUrl: Map<string, ReusableRouteKind>,
  existingRouteKinds: Map<string, ReusableRouteKind>,
) {
  const normalizedStartingUrl = canonicalizeRouteForReuse(
    input.target.startingUrl,
    anchorUrl,
  );
  const startingUrlPreferredKind =
    (normalizedStartingUrl
      ? (observedRouteKindByUrl.get(normalizedStartingUrl) ??
        existingRouteKinds.get(normalizedStartingUrl) ??
        null)
      : null) ?? null;
  return { normalizedStartingUrl, startingUrlPreferredKind };
}
