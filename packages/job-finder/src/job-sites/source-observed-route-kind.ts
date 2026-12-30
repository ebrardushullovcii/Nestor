import type { SourceDebugWorkerAttempt } from "@nestor/contracts";
import {
  type ReusableRouteKind,
  decodeRoutePathname,
  isAuthOrAccountRoutePath,
  isApplicationRoutePath,
} from "./source-route-reuse";
import { tryParseUrl } from "./source-observed-urls";

function matchesObservedDetailPattern(
  pathname: string,
  detailRoutePatterns: readonly { pattern: string }[],
): boolean {
  const pathSegments = pathname.replace(/\/+$/u, "").split("/").filter(Boolean);
  if (pathSegments.length < 2) {
    return false;
  }
  return detailRoutePatterns.some(({ pattern }) => {
    const patternSegments = pattern
      .replace(/\/+$/u, "")
      .split("/")
      .filter(Boolean);
    if (patternSegments.length !== pathSegments.length) {
      return false;
    }
    return patternSegments.every(
      (segment, index) =>
        /^\{[^{}]+\}$/u.test(segment) ||
        segment.toLowerCase() === pathSegments[index]!.toLowerCase(),
    );
  });
}

export function inferObservedRouteKindFromContext(input: {
  url: string;
  targetStartingUrl: string;
  attemptPhase?: SourceDebugWorkerAttempt["phase"];
  contextLine?: string;
  existingRouteKinds: ReadonlyMap<string, ReusableRouteKind>;
  detailRoutePatterns: readonly { pattern: string }[];
}): ReusableRouteKind | null {
  const parsed = tryParseUrl(input.url);
  if (!parsed) {
    return null;
  }
  const pathname = decodeRoutePathname(parsed.pathname);
  if (
    input.url !== input.targetStartingUrl &&
    matchesObservedDetailPattern(pathname, input.detailRoutePatterns)
  ) {
    return "detail";
  }

  const existingKind = input.existingRouteKinds.get(input.url);
  if (existingKind && existingKind !== "anchor") {
    return existingKind;
  }

  const contextKind = inferRouteKindFromContextLine(
    input.contextLine,
    () => input.url !== input.targetStartingUrl,
  );
  if (contextKind) return contextKind;
  if (input.url !== input.targetStartingUrl && input.attemptPhase) {
    const segments = pathname.split("/").filter(Boolean);
    const leaf = segments.at(-1) ?? "";
    if (
      input.attemptPhase === "job_detail_validation" &&
      segments.length >= 2 &&
      !isAuthOrAccountRoutePath(pathname) &&
      !isApplicationRoutePath(pathname) &&
      (/^\d+$/u.test(leaf) || leaf.includes("-") || leaf.includes("_"))
    ) {
      return "detail";
    }
    if (
      input.attemptPhase === "search_filter_probe" &&
      parsed.search.length > 1
    ) {
      return "search";
    }
  }

  return null;
}

function inferRouteKindFromContextLine(
  rawContextLine: string | undefined,
  isDifferentRoute: () => boolean,
): ReusableRouteKind | undefined {
  const contextLine = rawContextLine?.trim() ?? "";
  if (contextLine) {
    if (
      isDifferentRoute() &&
      (/^(?:detail note):/iu.test(contextLine) ||
        /\b(?:job detail|detail page|detail route|detail url|posting page|vacancy page)\b/iu.test(
          contextLine,
        ))
    ) {
      return "detail";
    }
    if (
      /^filter note:/iu.test(contextLine) ||
      /\b(?:search (?:route|page|endpoint|url)|filter(?:ed)? (?:route|page|url|results))\b/iu.test(
        contextLine,
      )
    ) {
      return "search";
    }
    if (
      /\b(?:start(?:ing)? (?:future )?discovery|listing (?:route|page|url)|jobs? index|careers? page|board index)\b/iu.test(
        contextLine,
      )
    ) {
      return "listing";
    }
    if (
      /^apply note:/iu.test(contextLine) ||
      /\b(?:apply (?:route|page|url|form|wizard))\b/iu.test(contextLine)
    ) {
      return "apply";
    }
  }
}
