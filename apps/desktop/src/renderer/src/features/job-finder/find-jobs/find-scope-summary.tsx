import type { SavedJobReview, TriageStage } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { describeFloor } from "./find-jobs-list";
import { SummaryPart } from "./find-summary-part";

export function renderFindScope(input: {
  scope: { matching: number; found: number; below: number; unscored: number };
  totalCapped: boolean;
  review: SavedJobReview | undefined;
  dateFiltered: boolean;
  text: string;
  floor: number | null;
  stage: TriageStage;
  belowFloorCapped: boolean | undefined;
  chooseFloor: (floor: number | null) => void;
}) {
  const { scope, chooseFloor } = input;
  const { matchingText, floorScope, scopeText, belowPart } =
    describeFindScope(input);
  const scopeParts = (parts: (string | null)[]) =>
    parts
      .filter((part): part is string => part !== null)
      .map((part, index) => (
        <SummaryPart first={index === 0} key={index}>
          {part}
        </SummaryPart>
      ));
  return (
    <span className="contents tabular-nums" data-list-scope>
      {floorScope && floorScope.unscored > 0 ? (
        <>
          <span className="hidden @lg/listbar:contents">
            {scopeParts([
              scopeText,
              belowPart,
              `${floorScope.unscored.toLocaleString()} not scored yet`,
            ])}
          </span>
          {/* A narrow list says every part in short, so the parts still add
                up to the total ("14 of 27 · 9 below · 4 unscored"). */}
          <span className="contents @lg/listbar:hidden">
            {scopeParts([
              floorScope.ofAll
                ? `${matchingText} of ${scope.found.toLocaleString()}`
                : scopeText,
              belowPart === null ? null : `${floorScope.belowText} below`,
              `${floorScope.unscored.toLocaleString()} unscored`,
            ])}
          </span>
        </>
      ) : (
        scopeParts([scopeText, belowPart])
      )}
      {floorScope && (floorScope.ofAll || floorScope.below > 0) ? (
        <SummaryPart className="shrink-0">
          <Button
            className="px-0 font-medium underline-offset-2"
            onClick={() => chooseFloor(null)}
            size="xs"
            type="button"
            variant="link"
          >
            {/* A nearly empty list out of many found says how many
                    "Show all" brings back. */}
            {scope.matching <= 3 && scope.found > scope.matching
              ? `Show all ${scope.found.toLocaleString()}`
              : "Show all"}
          </Button>
        </SummaryPart>
      ) : null}
    </span>
  );
}
function describeFindScope(
  input: Omit<Parameters<typeof renderFindScope>[0], "chooseFloor">,
) {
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
  const scopeText = floorScope?.ofAll
    ? `${matchingText} of ${scope.found.toLocaleString()} jobs`
    : `${matchingText} ${scope.matching === 1 ? "job" : "jobs"}`;
  const belowPart =
    floorScope && floorScope.below > 0 && floor !== null
      ? `${floorScope.belowText} below ${describeFloor(floor).toLowerCase()}${floorScope.belowIncludesUnscored ? " or not scored" : ""}`
      : null;
  return { matchingText, floorScope, scopeText, belowPart };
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
