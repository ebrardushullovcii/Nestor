import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useMemo } from "react";
import { clearSelected, toSelectionInput } from "../../lists";
import type { useFindEmptyState } from "./find-empty-state";
import { FindJobsToolbar } from "./find-jobs-list";
import type { useDisplayedFindSummary } from "./find-summary";
import { type TriageAction } from "../fit/triage-actions";
import type { useAssistantFindContext } from "../use-find-assistant";
import type { useFindMoves } from "./use-find-moves";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./use-find-preferences";
import { SORTS, postingWindow } from "./use-find-preferences";
import type { useFindResults } from "./use-find-results";
import type { useFindRoute } from "../use-find-route";
import type { useFindSelection } from "./use-find-selection";

export function useFindBulkActions(input: {
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  results: ReturnType<typeof useFindResults>;
  currentView: ReturnType<typeof useAssistantFindContext>;
  moves: ReturnType<typeof useFindMoves>;
  displayedSummary: ReturnType<typeof useDisplayedFindSummary>;
  actions: readonly TriageAction[];
}) {
  const { previewSelected } = input.preferences;
  const { review } = input.scope;
  const { selectedCount, counting } = input.results;
  const { latest } = input.currentView;
  const { move } = input.moves;
  const { countText } = input.displayedSummary;
  const { actions } = input;
  const bulkActions = useMemo(() => {
    if (selectedCount === 0) return null;
    return (
      <>
        {review ? (
          <HintTip content="Preview the selected jobs and estimated cost before requesting fresh fit scores.">
            <Button
              aria-label={`Re-score ${countText} selected ${selectedCount === 1 ? "job" : "jobs"}`}
              disabled={counting}
              onClick={() => {
                const input = toSelectionInput(
                  latest.current.selection,
                  latest.current.filter,
                );
                if (input)
                  previewSelected.current?.(
                    "ids" in input
                      ? input
                      : {
                          ...input,
                          filter: { ...input.filter, stage: "found" },
                        },
                  );
              }}
              size="toolbar"
              type="button"
            >
              Re-score {countText}
            </Button>
          </HintTip>
        ) : null}
        {actions.map((action, index) => (
          <Button
            aria-label={
              counting
                ? undefined
                : `${action.bulk(countText)} ${selectedCount === 1 ? "job" : "jobs"}`
            }
            disabled={counting}
            key={action.to}
            onClick={() => void move(action)}
            size="toolbar"
            title={`${action.verb} · ${action.key.toUpperCase()}`}
            type="button"
            variant={!review && index === 0 ? "primary" : "ghost"}
          >
            {/* Named by scope, so it never reads as the open job's own
            move: "Shortlist 3", not a second "Shortlist". */}
            {counting ? action.verb : action.bulk(countText)}
          </Button>
        ))}
      </>
    );
  }, [actions, countText, counting, move, review, selectedCount]);
  return { bulkActions };
}

export function useFindToolbar(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  emptyState: ReturnType<typeof useFindEmptyState>;
  displayedSummary: ReturnType<typeof useDisplayedFindSummary>;
}) {
  const { status } = input.route;
  const {
    setSortByStage,
    clearDates,
    latestOnly,
    setLatestOnly,
    postingDate,
    setPostingDate,
    companyFilter,
    clearCompanyFilter,
  } = input.preferences;
  const {
    sourceIds,
    stage,
    review,
    showDates,
    text,
    setText,
    clearSourceFilter,
    changeReview,
  } = input.scope;
  const { floor, chooseFloor } = input.fit;
  const { setSelection, setLinkedRow } = input.selection;
  const { sort, list } = input.results;
  const { counts } = input.emptyState;
  const { shownFloor, displayed } = input.displayedSummary;
  const hasLatestToggle =
    showDates && Boolean(status.search) && counts.found > 0;

  const listToolbar = useMemo(
    () =>
      !review &&
      list.countsKnown &&
      counts[stage] === 0 &&
      !text.trim() &&
      !companyFilter &&
      !sourceIds &&
      (!showDates ||
        (postingDate.choice === "all" && !hasLatestToggle)) ? null : (
        <FindJobsToolbar
          review={review}
          scopeFilters={
            Number(Boolean(companyFilter)) + Number(Boolean(sourceIds))
          }
          fitDetails={displayed.fitDetails}
          latest={
            hasLatestToggle
              ? {
                  on: latestOnly,
                  toggle: () => setLatestOnly((value) => !value),
                }
              : undefined
          }
          onClearFilters={() => {
            if (stage === "found" && !review) chooseFloor(null);
            if (showDates) clearDates();
            if (companyFilter) clearCompanyFilter();
            if (sourceIds) clearSourceFilter();
          }}
          postingDate={
            showDates
              ? {
                  choice: postingDate.choice,
                  onChange: (choice) =>
                    setPostingDate({ choice, filter: postingWindow(choice) }),
                }
              : undefined
          }
          onReview={changeReview}
          fitFloor={
            stage === "found" && !review
              ? { floor: shownFloor, requested: floor }
              : null
          }
          onSort={(next) => {
            setSelection(clearSelected);
            setLinkedRow(null);
            setSortByStage((current) => ({
              ...current,
              [stage]: next,
            }));
          }}
          onFloor={chooseFloor}
          onText={setText}
          sort={sort}
          sorts={SORTS[stage]}
          text={text}
        />
      ),
    [
      changeReview,
      chooseFloor,
      clearCompanyFilter,
      companyFilter,
      counts[stage],
      floor,
      shownFloor,
      clearSourceFilter,
      list.countsKnown,
      postingDate.choice,
      review,
      clearDates,
      displayed.fitDetails,
      hasLatestToggle,
      latestOnly,
      setLatestOnly,
      setText,
      showDates,
      sort,
      sourceIds,
      stage,
      text,
    ],
  );
  return { listToolbar };
}
