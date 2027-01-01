import { JOB_FIT_BANDS } from "@nestor/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  ActiveFilter,
  EmployerFilter,
  formatCount,
  ListSummary,
} from "../../lists";
import type { useFindEmptyState } from "./find-empty-state";
import { describeFindScope } from "./find-scope-summary";
import { renderFindSummaryActions } from "./find-summary-actions";
import { LATEST_SEARCH_HINT } from "./find-filters";
import { POSTING_DATES } from "./find-scope-controls";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./use-find-preferences";
import type { useFindResults } from "./use-find-results";
import type { useFindRoute } from "../use-find-route";
import type { useFindSelection } from "./use-find-selection";

export function useFindSummary(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  results: ReturnType<typeof useFindResults>;
  emptyState: ReturnType<typeof useFindEmptyState>;
}) {
  const { status, searchParams } = input.route;
  const {
    companyFilter,
    clearCompanyFilter,
    latestOnly,
    setLatestOnly,
    postingDate,
    setPostingDate,
  } = input.preferences;
  const {
    stage,
    review,
    showDates,
    dateFiltered: dateOrLatest,
    text,
    sourceIds,
    clearSourceFilter,
  } = input.scope;
  const { floor, chooseFloor } = input.fit;
  const { filterKey, pinnedLink, list, matching, totalCapped } = input.results;
  const { counts } = input.emptyState;
  const narrowed = dateOrLatest || Boolean(companyFilter || sourceIds);

  const scope = useFitCounts({
    filtered: Boolean(review || narrowed || text.trim()),
    totalCapped,
    belowFloorCapped: list.belowFloorCapped,
    below: list.belowFloor ?? 0,
    loading: list.loading,
    matching,
    found: counts.found,
    filterKey,
  });
  const { scopeText, fitDetails, showAll } = describeFindScope({
    scope,
    totalCapped,
    review,
    dateFiltered: narrowed,
    text,
    floor,
    stage,
    belowFloorCapped: list.belowFloorCapped,
  });
  const fitLabel =
    floor === JOB_FIT_BANDS.good
      ? "Good fit or better"
      : floor === JOB_FIT_BANDS.strong
        ? "Strong fit"
        : `Fit ${floor}+`;
  const siteLabel = sourceIds
    ? searchParams.getAll("sourceLabel").join(", ") || "Selected sites"
    : null;
  const dateChoice =
    showDates && postingDate.choice !== "all" ? postingDate.choice : null;
  const latestActive = showDates && Boolean(status.search) && latestOnly;
  const summary = useMemo(
    () => (
      <ListSummary
        filters={
          <>
            {stage === "found" && floor !== null ? (
              <ActiveFilter
                clearLabel={showAll}
                label={fitLabel}
                onClear={() => chooseFloor(null)}
                title={fitDetails ? `${fitLabel} · ${fitDetails}` : undefined}
              />
            ) : null}
            {dateChoice ? (
              <ActiveFilter
                label={POSTING_DATES[dateChoice]}
                onClear={() =>
                  setPostingDate({ choice: "all", filter: undefined })
                }
              />
            ) : null}
            {latestActive ? (
              <ActiveFilter
                label="New in latest search"
                onClear={() => setLatestOnly(false)}
                title={LATEST_SEARCH_HINT}
              />
            ) : null}
            {companyFilter ? (
              <EmployerFilter
                company={companyFilter}
                onClear={clearCompanyFilter}
              />
            ) : null}
            {siteLabel ? (
              <ActiveFilter
                clearLabel="Clear site filter"
                label={siteLabel}
                onClear={clearSourceFilter}
                title={`All dates · ${siteLabel}`}
              />
            ) : null}
            {pinnedLink ? <span>First job opened from link</span> : null}
            {renderFindSummaryActions({ status, list, review })}
          </>
        }
      >
        <span className="tabular-nums" data-list-scope>
          {scopeText}
        </span>
      </ListSummary>
    ),
    [
      chooseFloor,
      clearCompanyFilter,
      clearSourceFilter,
      companyFilter,
      dateChoice,
      fitDetails,
      fitLabel,
      floor,
      latestActive,
      list,
      pinnedLink,
      review,
      scopeText,
      setLatestOnly,
      setPostingDate,
      showAll,
      siteLabel,
      stage,
      status,
    ],
  );
  return { summary, fitDetails };
}

function useFitCounts(input: {
  filtered: boolean;
  totalCapped: boolean;
  belowFloorCapped: boolean | undefined;
  below: number;
  loading: boolean;
  matching: number;
  found: number;
  filterKey: string;
}) {
  const {
    filtered,
    totalCapped,
    belowFloorCapped,
    below,
    loading,
    matching,
    found,
    filterKey,
  } = input;
  const unscoredNow =
    filtered || totalCapped || belowFloorCapped
      ? 0
      : Math.max(0, found - matching - below);
  // Stage counts can lag a hide. Keep the last coherent set of counts
  // until the stage count catches up.
  const nowScope = {
    filters: filterKey,
    matching,
    found,
    below,
    unscored: unscoredNow,
  };
  const scopeSeen = useRef(nowScope);
  const scope =
    !filtered &&
    scopeSeen.current.filters === nowScope.filters &&
    scopeSeen.current.found === found &&
    unscoredNow > scopeSeen.current.unscored
      ? scopeSeen.current
      : nowScope;
  useEffect(() => {
    // Held counts still belong to the previous filter.
    if (!loading) scopeSeen.current = scope;
  }, [
    loading,
    scope.filters,
    scope.matching,
    scope.found,
    scope.below,
    scope.unscored,
  ]);

  return scope;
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
  const { summary, fitDetails } = input.summary;

  // Keep the pressed floor with the rows it describes. Only a committed
  // result can become the snapshot for the next switch, even mid-read.
  const shown = useRef({ floor, summary, fitDetails, empty });
  useLayoutEffect(() => {
    if (!list.stale) shown.current = { floor, summary, fitDetails, empty };
  }, [list.stale, floor, summary, fitDetails, empty]);
  const displayed = list.stale
    ? shown.current
    : { floor, summary, fitDetails, empty };
  const shownFloor = displayed.floor;
  // A held list let go after its wait paints its placeholders at once.
  const placeholderNow = firstRead || list.holdExpired;
  const countText =
    selectedCount === 0
      ? "0"
      : `${formatCount(selectedCount)}${totalCapped && selection.all ? "+" : ""}`;

  return { displayed, shownFloor, placeholderNow, countText };
}
