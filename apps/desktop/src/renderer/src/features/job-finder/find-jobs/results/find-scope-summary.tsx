import type { SavedJobReview, TriageStage } from "@nestor/contracts";
import { describeFloor } from "./find-jobs-list";

export function describeFindScope(input: {
  scope: { matching: number; found: number; below: number; unscored: number };
  totalCapped: boolean;
  review: SavedJobReview | undefined;
  dateFiltered: boolean;
  text: string;
  floor: number | null;
  stage: TriageStage;
  belowFloorCapped: boolean | undefined;
}) {
  const {
    scope,
    totalCapped,
    review,
    dateFiltered,
    text,
    floor,
    belowFloorCapped,
  } = input;
  const matchingText = `${scope.matching.toLocaleString()}${totalCapped ? "+" : ""}`;
  // The list read caps its below-floor count at 1,000. "1,000+ below good
  // fit" under a near-empty list hid where thousands of jobs went. Without
  // a text, date or review filter every found job not listed is either
  // below the floor or not scored yet, and the stage count is exact, so
  // the line says that exact number instead of the cap.
  const exactRest =
    belowFloorCapped &&
    !review &&
    !dateFiltered &&
    !text.trim() &&
    !totalCapped &&
    scope.found > scope.matching
      ? scope.found - scope.matching
      : null;
  const floorScope = describeFloorScope(input, exactRest);
  const scopeText = `${matchingText} ${scope.matching === 1 ? "job" : "jobs"}`;
  const belowPart =
    floorScope && floorScope.below > 0 && floor !== null
      ? `${floorScope.belowText} below ${describeFloor(floor).toLowerCase()}${floorScope.belowIncludesUnscored ? " or not scored" : ""}`
      : null;
  const fitDetails = [
    floorScope?.ofAll
      ? `${matchingText} of ${scope.found.toLocaleString()} jobs`
      : null,
    belowPart,
    floorScope && floorScope.unscored > 0
      ? `${floorScope.unscored.toLocaleString()} not scored yet`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const showAll =
    scope.matching <= 3 && scope.found > scope.matching
      ? `Show all ${scope.found.toLocaleString()}`
      : "Show all";
  return { scopeText, fitDetails, showAll };
}

function describeFloorScope(
  input: Parameters<typeof describeFindScope>[0],
  exactRest: number | null,
) {
  const { scope, stage, floor, belowFloorCapped, dateFiltered, text } = input;
  const unscored = scope.unscored;
  return stage === "found" && floor !== null
    ? {
        below: exactRest ?? scope.below,
        belowText:
          exactRest !== null
            ? exactRest.toLocaleString()
            : `${scope.below.toLocaleString()}${belowFloorCapped ? "+" : ""}`,
        belowIncludesUnscored: exactRest !== null,
        // "of all found" only without a text filter, which counts apart.
        ofAll: !dateFiltered && !text.trim() && scope.found > scope.matching,
        unscored,
      }
    : null;
}
