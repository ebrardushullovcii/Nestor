import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { formatCount } from "../lists";
import type { useFindEmptyState } from "./find-empty-state";
import { renderFindScope } from "./find-scope-summary";
import { renderFindSummaryActions } from "./find-summary-actions";
import { SummaryPart } from "./find-summary-part";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./use-find-preferences";
import type { useFindResults } from "./use-find-results";
import type { useFindRoute } from "./use-find-route";
import type { useFindSelection } from "./use-find-selection";

const SUMMARY_LINE_CLASS =
  "-ml-1 flex flex-wrap items-center gap-x-3.5 gap-y-0.5 pl-1 [clip-path:inset(-8px_-8px_-8px_0)]";
export function useFindSummary(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  results: ReturnType<typeof useFindResults>;
  emptyState: ReturnType<typeof useFindEmptyState>;
}) {
  const { status } = input.route;
  const { setReview, normalText, setReviewText, latestOnly, setLatestOnly } =
    input.preferences;
  const { stage, review, showDates, dateFiltered, text } = input.scope;
  const { floor, chooseFloor } = input.fit;
  const { filterKey, pinnedLink, list, matching, totalCapped } = input.results;
  const { counts } = input.emptyState;

  // The list's scope in plain words, on the row under its tools:
  // "5 of 11 jobs · 6 below good fit · Show all".
  const unscoredNow =
    review ||
    dateFiltered ||
    text.trim() ||
    totalCapped ||
    list.belowFloorCapped
      ? 0
      : Math.max(0, counts.found - matching - (list.belowFloor ?? 0));
  // Hide takes a scored job out of the list at once, before the stage counts
  // catch up: for a moment "found" still counts it and the difference read
  // as one more job "not scored yet". With the same number found, the jobs
  // waiting for a score never grow (new jobs change "found"), so the line
  // keeps its last set of numbers, all of them together ("14 of 27 · 9
  // below · 4 not scored", never "13 of 27 · 9 below · 4" adding to 26),
  // until the counts agree again.
  const nowScope = {
    filters: filterKey,
    matching,
    found: counts.found,
    below: list.belowFloor ?? 0,
    unscored: unscoredNow,
  };
  const scopeSeen = useRef(nowScope);
  const scope =
    !review &&
    scopeSeen.current.filters === nowScope.filters &&
    scopeSeen.current.found === counts.found &&
    unscoredNow > scopeSeen.current.unscored
      ? scopeSeen.current
      : nowScope;
  useEffect(() => {
    // Held counts still belong to the previous filter.
    if (!list.loading) scopeSeen.current = scope;
  }, [
    list.loading,
    scope.filters,
    scope.matching,
    scope.found,
    scope.below,
    scope.unscored,
  ]);

  const summary = useMemo(
    () => (
      <span className={SUMMARY_LINE_CLASS}>
        {renderFindScope({
          scope,
          totalCapped,
          review,
          dateFiltered,
          text,
          floor,
          stage,
          belowFloorCapped: list.belowFloorCapped,
          chooseFloor,
        })}
        {pinnedLink ? (
          <SummaryPart>First job opened from link</SummaryPart>
        ) : null}
        {renderFindSummaryActions({
          status,
          list,
          counts,
          stage,
          review,
          showDates,
          latestOnly,
          setLatestOnly,
          normalText,
          setReviewText,
          setReview,
        })}
      </span>
    ),
    [
      chooseFloor,
      counts.found,
      dateFiltered,
      floor,
      latestOnly,
      list.belowFloorCapped,
      list.error,
      list.loading,
      list.nextCursor,
      list.rows,
      list.total,
      list.totalCapped,
      normalText,
      pinnedLink,
      review,
      scope.below,
      scope.found,
      scope.matching,
      scope.unscored,
      showDates,
      stage,
      status.fitChecking,
      status.fitRechecking,
      status.fitRunning,
      status.fitWaitingOnApply,
      status.search,
      text,
      totalCapped,
    ],
  );
  return { summary };
}

export function useDisplayedFindSummary(input: {
  fit: ReturnType<typeof useFindFloor>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  emptyState: ReturnType<typeof useFindEmptyState>;
  summary: ReturnType<typeof useFindSummary>;
}) {
  const { floor } = input.fit;
  const { selection } = input.selection;
  const { list, selectedCount, totalCapped } = input.results;
  const { firstRead, empty } = input.emptyState;
  const { summary } = input.summary;

  // Keep the pressed floor with the rows it describes. Only a committed
  // result can become the snapshot for the next switch, even mid-read.
  const shown = useRef({ floor, summary, empty });
  useLayoutEffect(() => {
    if (!list.stale) shown.current = { floor, summary, empty };
  }, [list.stale, floor, summary, empty]);
  const displayed = list.stale ? shown.current : { floor, summary, empty };
  const shownFloor = displayed.floor;
  // A held list let go after its wait paints its placeholders at once.
  const placeholderNow = firstRead || list.holdExpired;
  const countText =
    selectedCount === 0
      ? "0"
      : `${formatCount(selectedCount)}${totalCapped && selection.all ? "+" : ""}`;

  return { displayed, shownFloor, placeholderNow, countText };
}
