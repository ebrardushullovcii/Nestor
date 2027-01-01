import type { BuildSourceIntelligenceInput } from "../instructions/source-intelligence-input";
import type { SourceDebugWorkerAttempt } from "@nestor/contracts";
import {
  deduplicateTopicLines,
  stripGuidanceLabelPrefix,
} from "../instructions/source-guidance-topics";
import { isRuntimeStopNotice } from "../instructions/source-instruction-evidence";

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
