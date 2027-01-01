import type { SourceDebugWorkerAttempt } from "@nestor/contracts";
import {
  type SourceIntelligenceArtifact,
  type SourceInstructionArtifact,
  type JobDiscoveryCollectionMethod,
  SourceIntelligenceArtifactSchema,
  type JobDiscoveryTarget,
} from "@nestor/contracts";
import type { BuildSourceIntelligenceInput } from "./source-intelligence-input";
import {
  isSourceDebugRunDiagnostic,
  isRuntimeStopNotice,
} from "./source-instruction-evidence";
import { extractDetailRoutePatterns } from "../route-evidence/source-detail-route-evidence";
import {
  extractSameHostUrls,
  tryParseUrl,
} from "../route-evidence/source-observed-urls";
import { detectProvider } from "../public-feeds/source-provider-capability";
import { buildStartingRoutes } from "../route-evidence/source-starting-routes";
import {
  uniqueRoutes,
  inferRouteKind,
} from "../route-evidence/source-route-reuse";
import {
  extractConciseControlNames,
  extractSelectorFingerprints,
} from "../route-evidence/source-control-evidence";

import { collectApplyEvidence } from "../route-evidence/source-apply-evidence";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import { inferApplyPath } from "../route-evidence/source-apply-path";
import {
  deduplicateTopicLines,
  stripGuidanceLabelPrefix,
} from "./source-guidance-topics";

function inferPreferredCollectionMethod(
  provider: SourceIntelligenceArtifact["provider"],
  routes: readonly { kind: string }[],
  existing: SourceInstructionArtifact | null,
): JobDiscoveryCollectionMethod {
  const forced = existing?.intelligence.overrides.forceMethod ?? null;
  if (forced) {
    return forced;
  }

  if (provider?.apiAvailability === "available") {
    return "api";
  }

  if (routes.some((route) => route.kind === "search")) {
    return "listing_route";
  }

  if (
    routes.some(
      (route) => route.kind === "listing" || route.kind === "collection",
    )
  ) {
    return "careers_page";
  }

  return "fallback_search";
}

export function buildSourceIntelligenceArtifact(
  input: BuildSourceIntelligenceInput,
) {
  const orderedAttempts = [
    ...input.attempts.filter(
      (attempt) => attempt.phase !== "replay_verification",
    ),
    ...input.attempts.filter(
      (attempt) => attempt.phase === "replay_verification",
    ),
  ].map((attempt) => ({
    ...attempt,
    resultSummary: isSourceDebugRunDiagnostic(attempt.resultSummary, attempt)
      ? ""
      : attempt.resultSummary,
    confirmedFacts: attempt.confirmedFacts.filter(
      (line) => !isSourceDebugRunDiagnostic(line, attempt),
    ),
  }));
  const detailRoutePatterns = extractDetailRoutePatterns({
    target: input.target,
    attempts: orderedAttempts,
    currentArtifact: input.currentArtifact,
  });
  const {
    discoveredUrls,
    anchorUrl,
    provider,
    apiUnavailable,
    passedReplayAttempt,
  } = readSourceRouteEvidence(input, orderedAttempts);

  const startingRoutes = buildStartingRoutes({
    input,
    orderedAttempts,
    discoveredUrls,
    anchorUrl,
    provider,
    apiUnavailable,
    passedReplayAttempt,
    detailRoutePatterns,
  });
  const searchRouteTemplates = uniqueRoutes(
    startingRoutes.filter((route) => route.kind === "search"),
  );
  const preferredMethod: SourceIntelligenceArtifact["collection"]["preferredMethod"] =
    input.currentArtifact?.intelligence.overrides.forceMethod ??
    (apiUnavailable && passedReplayAttempt
      ? "browser"
      : inferPreferredCollectionMethod(
          provider,
          startingRoutes,
          input.currentArtifact,
        ));
  const stableControlNames = extractConciseControlNames(orderedAttempts);
  const selectorFingerprints = extractSelectorFingerprints({
    attempts: orderedAttempts,
    stableControlNames,
    detailRoutePatterns,
    startingRoutes,
    targetStartingUrl: input.target.startingUrl,
  });
  const listingMarkers = collectListingMarkers(
    input,
    orderedAttempts,
    stableControlNames,
  );
  const {
    authMarkers,
    consentMarkers,
    questionSurfaceHints,
    resumeUploadHints,
  } = collectApplyEvidence(input, orderedAttempts);
  const { failureFingerprints, replayVerified, verifiedAt } =
    readSourceReliability(input, passedReplayAttempt);

  return SourceIntelligenceArtifactSchema.parse({
    provider,
    collection: {
      preferredMethod,
      rankedMethods: rankCollectionMethods({
        input,
        provider,
        preferredMethod,
        searchRouteTemplates,
        startingRoutes,
      }),
      startingRoutes,
      searchRouteTemplates,
      detailRoutePatterns,
      listingMarkers,
    },
    apply: {
      applyPath: inferApplyPath(input.attempts, input.currentArtifact),
      authMarkers,
      consentMarkers,
      questionSurfaceHints,
      resumeUploadHints,
    },
    reliability: {
      selectorFingerprints,
      stableControlNames,
      failureFingerprints,
      verifiedAt,
      freshnessNotes: uniqueStrings([
        ...(replayVerified ||
        input.currentArtifact?.verification?.outcome === "passed"
          ? ["Replay verification succeeded."]
          : []),
        ...(input.currentArtifact?.intelligence.reliability.freshnessNotes ??
          []),
      ]),
    },
    overrides: input.currentArtifact?.intelligence.overrides ?? {
      forceMethod: null,
      deniedRoutePatterns: [],
      extraStartingRoutes: [],
    },
  });
}

export function inferSourceIntelligenceFromTarget(input: {
  target: JobDiscoveryTarget;
  currentArtifact: SourceInstructionArtifact | null;
}): SourceIntelligenceArtifact {
  if (input.currentArtifact?.intelligence) {
    return SourceIntelligenceArtifactSchema.parse(
      input.currentArtifact.intelligence,
    );
  }

  const provider = detectProvider(input.target, []);
  const startingRoute = {
    url: input.target.startingUrl,
    label: "Starting URL",
    kind: inferRouteKind(input.target.startingUrl),
    confidence: 0.72,
  };

  return SourceIntelligenceArtifactSchema.parse({
    provider,
    collection: {
      preferredMethod: inferPreferredCollectionMethod(
        provider,
        [startingRoute],
        input.currentArtifact,
      ),
      rankedMethods: uniqueStrings(
        [
          provider?.apiAvailability === "available" ? "api" : null,
          startingRoute.kind === "search" ? "listing_route" : null,
          startingRoute.kind === "listing" ||
          startingRoute.kind === "collection"
            ? "careers_page"
            : null,
          "careers_page",
          "fallback_search",
        ].filter(
          (value): value is JobDiscoveryCollectionMethod => value !== null,
        ),
      ),
      startingRoutes: [startingRoute],
      searchRouteTemplates:
        startingRoute.kind === "search" ? [startingRoute] : [],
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
      freshnessNotes: [
        "Derived from the current target URL before source-debug validation.",
      ],
    },
    overrides: {
      forceMethod: null,
      deniedRoutePatterns: [],
      extraStartingRoutes: [],
    },
  });
}

function readSourceRouteEvidence(
  input: BuildSourceIntelligenceInput,
  orderedAttempts: SourceDebugWorkerAttempt[],
) {
  const routeLines = orderedAttempts.flatMap((attempt) => [
    ...attempt.confirmedFacts,
    ...(attempt.phaseEvidence?.routeSignals ?? []),
  ]);
  const discoveredUrls = extractSameHostUrls(input.target, routeLines);
  const anchorUrl = tryParseUrl(input.target.startingUrl);
  const detectedProvider = detectProvider(input.target, discoveredUrls);
  const knownProvider =
    input.currentArtifact?.intelligence.provider ?? detectedProvider;
  const provider =
    detectedProvider &&
    input.missingProviderApiUrl === detectedProvider.publicApiUrlTemplate
      ? { ...detectedProvider, apiAvailability: "unavailable" as const }
      : knownProvider;
  const apiUnavailable = provider?.apiAvailability === "unavailable";
  const passedReplayAttempt = orderedAttempts.findLast(
    (attempt) =>
      attempt.phase === "replay_verification" &&
      attempt.outcome === "succeeded",
  );
  return {
    discoveredUrls,
    anchorUrl,
    provider,
    apiUnavailable,
    passedReplayAttempt,
  };
}
function readSourceReliability(
  input: BuildSourceIntelligenceInput,
  passedReplayAttempt: SourceDebugWorkerAttempt | undefined,
) {
  const failureFingerprints = uniqueStrings(
    input.attempts.flatMap((attempt) =>
      attempt.outcome === "succeeded"
        ? []
        : [
            ...(attempt.blockerSummary ? [attempt.blockerSummary] : []),
            ...(attempt.completionReason &&
            attempt.completionMode !== "structured_finish"
              ? [attempt.completionReason]
              : []),
          ],
    ),
  );
  const replayVerified =
    input.verification?.outcome === "passed" || Boolean(passedReplayAttempt);
  const verifiedAt =
    (input.verification?.outcome === "passed"
      ? input.verification.verifiedAt
      : null) ??
    (passedReplayAttempt
      ? (passedReplayAttempt.completedAt ?? passedReplayAttempt.startedAt)
      : null) ??
    input.currentArtifact?.verification?.verifiedAt ??
    null;
  return { failureFingerprints, replayVerified, verifiedAt };
}
function rankCollectionMethods({
  input,
  provider,
  preferredMethod,
  searchRouteTemplates,
  startingRoutes,
}: {
  input: BuildSourceIntelligenceInput;
  provider: SourceIntelligenceArtifact["provider"];
  preferredMethod: SourceIntelligenceArtifact["collection"]["preferredMethod"];
  searchRouteTemplates: SourceIntelligenceArtifact["collection"]["searchRouteTemplates"];
  startingRoutes: SourceIntelligenceArtifact["collection"]["startingRoutes"];
}) {
  return uniqueStrings(
    [
      input.currentArtifact?.intelligence.overrides.forceMethod ?? null,
      preferredMethod,
      provider?.apiAvailability === "available" ? "api" : null,
      searchRouteTemplates.length > 0 ? "listing_route" : null,
      startingRoutes.some(
        (route) => route.kind === "listing" || route.kind === "collection",
      )
        ? "careers_page"
        : null,
      "fallback_search",
    ].filter(
      (
        value,
      ): value is SourceIntelligenceArtifact["collection"]["preferredMethod"] =>
        value !== null,
    ),
  );
}

const LISTING_MARKER_PATTERN =
  /\b(?:card|cards|listing|listings|result list|results|pagination|load more|infinite scroll|detail (?:page|frame|view)|job (?:link|row|item|card))\b/iu;

export function collectListingMarkers(
  input: BuildSourceIntelligenceInput,
  orderedAttempts: readonly SourceDebugWorkerAttempt[],
  stableControlNames: readonly string[],
) {
  const listingMarkers = deduplicateTopicLines([
    ...(
      input.currentArtifact?.intelligence.collection.listingMarkers ?? []
    ).filter((line) => !isRuntimeStopNotice(line)),
    ...stableControlNames.filter((value) =>
      /job|listing|result|card/i.test(value),
    ),
    ...orderedAttempts.flatMap((attempt) =>
      attempt.confirmedFacts
        .filter(
          (fact) =>
            !/^apply note:/i.test(fact) && LISTING_MARKER_PATTERN.test(fact),
        )
        .map(stripGuidanceLabelPrefix),
    ),
  ]);
  return listingMarkers;
}
