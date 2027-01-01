import type {
  JobDiscoveryTarget,
  SourceDebugWorkerAttempt,
  SourceInstructionArtifact,
  SourceIntelligenceArtifact,
} from "@nestor/contracts";
import { tryParseUrl, extractSameHostUrls } from "./source-observed-urls";
import {
  detailPatternShapeKey,
  TRAILING_PATTERN_PUNCTUATION,
  normalizeDetailPatternPath,
  generalizeConcreteDetailPathname,
  isBroadFacetOnlyDetailPattern,
} from "./source-detail-route-shape";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  decodeRoutePathname,
  isBrokenOrTemplatedRoutePath,
  isAuthOrAccountRoutePath,
  isApplicationRoutePath,
  inferRouteKind,
} from "./source-route-reuse";

export function extractDetailRoutePatterns(input: {
  target: JobDiscoveryTarget;
  attempts: readonly SourceDebugWorkerAttempt[];
  currentArtifact: SourceInstructionArtifact | null;
}): SourceIntelligenceArtifact["collection"]["detailRoutePatterns"] {
  const anchorUrl = tryParseUrl(input.target.startingUrl);
  const byShape = new Map<string, DetailPatternEntry>();

  const register: RegisterDetailPattern = (
    pattern,
    { label, confidence, explicit, fromDetailPhase },
  ) => {
    const shape = detailPatternShapeKey(pattern);
    if (!shape) {
      return;
    }
    const existing = byShape.get(shape);
    if (!existing) {
      byShape.set(shape, {
        pattern,
        label,
        confidence,
        explicit,
        fromDetailPhase,
      });
      return;
    }
    if (explicit && !existing.explicit) {
      byShape.set(shape, {
        pattern,
        label,
        confidence,
        explicit,
        fromDetailPhase: existing.fromDetailPhase || fromDetailPhase,
      });
    } else if (fromDetailPhase && !existing.fromDetailPhase) {
      existing.fromDetailPhase = true;
    }
  };

  // 1. Explicit templated detail routes mentioned in confirmedFacts / summaries.
  for (const attempt of input.attempts) {
    const isDetailPhase = attempt.phase === "job_detail_validation";
    const lines = [attempt.resultSummary, ...attempt.confirmedFacts];
    for (const line of lines) {
      registerTemplatedDetailRoutes(line, anchorUrl, isDetailPhase, register);
    }
  }

  registerConcreteDetailRoutes(input, register);

  // 3. Retain non-redundant existing detail route patterns (re-normalized so
  // legacy trailing punctuation or hub routes are cleaned on re-check).
  for (const existing of input.currentArtifact?.intelligence.collection
    .detailRoutePatterns ?? []) {
    const normalized = normalizeDetailPatternPath(existing.pattern);
    if (normalized) {
      register(normalized, {
        label: existing.label,
        confidence: existing.confidence,
        explicit: false,
        fromDetailPhase: false,
      });
    }
  }

  return selectDetailRoutePatterns(byShape);
}

type RegisterDetailPattern = (
  pattern: string,
  evidence: {
    label: string;
    confidence: number;
    explicit: boolean;
    fromDetailPhase: boolean;
  },
) => void;

function registerTemplatedDetailRoutes(
  line: string,
  anchorUrl: URL | null,
  isDetailPhase: boolean,
  register: RegisterDetailPattern,
) {
  const normalizedLine = normalizeText(line);
  if (
    !normalizedLine ||
    normalizedLine.includes("returns 404") ||
    normalizedLine.includes("broken route") ||
    normalizedLine.includes("not a working")
  ) {
    return;
  }

  // Raw absolute same-host URLs (preserved before URL percent-encoding).
  for (const match of line.matchAll(
    /https?:\/\/([A-Za-z0-9.-]+(?::\d+)?)(\/[^\s)\]>"']+)/giu,
  )) {
    const host = match[1]?.split(":")[0]?.toLowerCase() ?? "";
    const rawPath = match[2] ?? "";
    if (anchorUrl && host !== anchorUrl.hostname.toLowerCase()) {
      continue;
    }
    if (!/[<>{}]|\/:[A-Za-z0-9._-]+/u.test(rawPath)) {
      continue;
    }
    const cleanedRaw = rawPath.replace(TRAILING_PATTERN_PUNCTUATION, "");
    const pattern = normalizeDetailPatternPath(cleanedRaw);
    if (pattern) {
      register(pattern, {
        label: "Observed detail route pattern",
        confidence: 0.9,
        explicit: true,
        fromDetailPhase: isDetailPhase,
      });
    }
  }

  // Relative templated path patterns such as /at/<company-slug>/<job-slug> or /jobs/{id}.
  for (const match of line.matchAll(
    /(?:^|[\s(`"'[])(\/(?:[A-Za-z0-9._~-]+|<[A-Za-z0-9._-]+>|\{[A-Za-z0-9._-]+\}|:[A-Za-z0-9._-]+)(?:\/(?:[A-Za-z0-9._~-]+|<[A-Za-z0-9._-]+>|\{[A-Za-z0-9._-]+\}|:[A-Za-z0-9._-]+))+)/gu,
  )) {
    const rawPath = (match[1] ?? "").replace(TRAILING_PATTERN_PUNCTUATION, "");
    if (!/[<>{}]|\/:[A-Za-z0-9._-]+/u.test(rawPath)) {
      continue;
    }
    const pattern = normalizeDetailPatternPath(rawPath);
    if (pattern) {
      register(pattern, {
        label: "Observed detail route pattern",
        confidence: 0.9,
        explicit: true,
        fromDetailPhase: isDetailPhase,
      });
    }
  }
}

type DetailPatternEntry = {
  pattern: string;
  label: string;
  confidence: number;
  explicit: boolean;
  fromDetailPhase: boolean;
};

function registerConcreteDetailRoutes(
  input: {
    target: JobDiscoveryTarget;
    attempts: readonly SourceDebugWorkerAttempt[];
  },
  register: RegisterDetailPattern,
) {
  // 2. Concrete observed detail URLs in routeSignals and confirmedFacts.
  const detailPhases = new Set([
    "job_detail_validation",
    "apply_path_validation",
    "replay_verification",
  ]);
  for (const attempt of input.attempts) {
    const isDetailPhase = attempt.phase === "job_detail_validation";
    const urls = extractSameHostUrls(input.target, [
      ...(attempt.phaseEvidence?.routeSignals ?? []),
      ...attempt.confirmedFacts,
    ]);
    for (const url of urls) {
      if (url === input.target.startingUrl) {
        continue;
      }
      const parsed = tryParseUrl(url);
      if (!parsed) {
        continue;
      }
      const pathname = decodeRoutePathname(parsed.pathname);
      if (
        isBrokenOrTemplatedRoutePath(pathname, parsed.search) ||
        isAuthOrAccountRoutePath(pathname) ||
        isApplicationRoutePath(pathname)
      ) {
        continue;
      }
      const kind = inferRouteKind(url);
      const looksLikeDynamicDetail = looksLikeConcreteDetail(
        pathname,
        kind,
        isDetailPhase,
        () => detailPhases.has(attempt.phase),
      );
      if (!looksLikeDynamicDetail) {
        continue;
      }
      const pattern = generalizeConcreteDetailPathname(parsed.pathname);
      if (pattern) {
        register(pattern, {
          label: "Observed detail URL pattern",
          confidence: 0.82,
          explicit: false,
          fromDetailPhase: isDetailPhase,
        });
      }
    }
  }
}

function selectDetailRoutePatterns(byShape: Map<string, DetailPatternEntry>) {
  const entries = [...byShape.entries()];
  const shapeSegmentsByKey = new Map(
    entries.map(([shape]) => [shape, shape.split("/")]),
  );
  const isStrictPrefixOfAnother = (shape: string): boolean => {
    const segments = shapeSegmentsByKey.get(shape) ?? [];
    if (segments.length === 0) return false;
    for (const [otherShape, otherSegments] of shapeSegmentsByKey) {
      if (otherShape === shape || otherSegments.length <= segments.length) {
        continue;
      }
      if (
        segments.every((segment, index) => segment === otherSegments[index])
      ) {
        return true;
      }
    }
    return false;
  };
  const withoutPrefixes = entries.filter(
    ([shape]) => !isStrictPrefixOfAnother(shape),
  );

  const isSpecificPattern = (entry: {
    pattern: string;
    explicit: boolean;
    fromDetailPhase: boolean;
  }): boolean => {
    if (isBroadFacetOnlyDetailPattern(entry.pattern)) {
      return false;
    }
    const segments = entry.pattern.split("/").filter(Boolean);
    return (
      entry.explicit ||
      entry.fromDetailPhase ||
      segments.length >= 3 ||
      segments.includes("{id}")
    );
  };
  const hasSpecificDetailPattern = withoutPrefixes.some(([, entry]) =>
    isSpecificPattern(entry),
  );
  const filtered = hasSpecificDetailPattern
    ? withoutPrefixes.filter(([, entry]) => {
        if (isBroadFacetOnlyDetailPattern(entry.pattern)) {
          return false;
        }
        const segments = entry.pattern.split("/").filter(Boolean);
        // When specific detail patterns exist (e.g. /at/{company}/{slug} or /jobs/{id}),
        // drop broad non-explicit 2-segment /{prefix}/{slug} patterns inferred outside
        // detail validation (commonly listing/category/hub pages under /jobs/...).
        if (
          !entry.explicit &&
          !entry.fromDetailPhase &&
          segments.length === 2 &&
          segments[1] === "{slug}"
        ) {
          return false;
        }
        return true;
      })
    : withoutPrefixes;

  return filtered.map(([, { pattern, label, confidence }]) => ({
    pattern,
    label,
    confidence,
  }));
}

function looksLikeConcreteDetail(
  pathname: string,
  kind: ReturnType<typeof inferRouteKind>,
  isDetailPhase: boolean,
  isDetailRelatedPhase: () => boolean,
) {
  const segments = pathname.split("/").filter(Boolean);
  const leaf = segments.at(-1) ?? "";
  const hasDynamicLeaf =
    /^\d+$/u.test(leaf) || leaf.includes("-") || leaf.includes("_");
  const looksLikeDynamicDetail =
    kind === "detail" ||
    (isDetailPhase &&
      segments.length >= 2 &&
      hasDynamicLeaf &&
      kind !== "search" &&
      kind !== "apply") ||
    (isDetailRelatedPhase() &&
      kind === "anchor" &&
      segments.length >= 2 &&
      hasDynamicLeaf);
  return looksLikeDynamicDetail;
}
