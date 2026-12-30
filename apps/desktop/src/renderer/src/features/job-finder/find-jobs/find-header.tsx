import { type TriageStage } from "@nestor/contracts";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { useMemo } from "react";
import { SourceLeadsButton } from "../job-sites/source-leads";
import { CountFigure, STAGE_LABEL, countWords } from "../lists";
import { PageHeader } from "../shared/page-header";
import { DailyRunControl } from "./daily-run-control";
import type { useFindEmptyState } from "./find-empty-state";
import { RescoreSavedJobs } from "./rescore-saved-jobs";
import { SearchPanel, SearchStatus } from "./search-panel";
import type { useFindPreferences, useSourceView } from "./use-find-preferences";
import type { useFindResults } from "./use-find-results";
import type { useFindRoute } from "./use-find-route";
import { TABS } from "./use-find-route";
import type { useFindScreenWidth } from "./use-find-screen-width";
import type {
  useFindSearch,
  useFindSearchError,
  useSearchStartControls,
} from "./use-find-search";
import type { useFindTopActions } from "./use-find-top-actions";

export function useFindHeader(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  searchControls: ReturnType<typeof useSearchStartControls>;
  width: ReturnType<typeof useFindScreenWidth>;
  searchError: ReturnType<typeof useFindSearchError>;
  results: ReturnType<typeof useFindResults>;
  search: ReturnType<typeof useFindSearch>;
  emptyState: ReturnType<typeof useFindEmptyState>;
  topActions: ReturnType<typeof useFindTopActions>;
}) {
  const { status } = input.route;
  const { previewSelected } = input.preferences;
  const { review } = input.scope;
  const { starting, siteTotal, setSiteTotal } = input.searchControls;
  const { statusBesideTabs } = input.width;
  const { searchError, clearSearchError } = input.searchError;
  const { list } = input.results;
  const { submitSearch, stopSearch, openMissingStaleRescore } = input.search;
  const { counts, firstRead, paused } = input.emptyState;
  const { handleSelectedQueued, handleOpenAiSettings, handleRetrySearch } =
    input.topActions;

  // Isolate upper screen chrome and toolbar from `activeId` changes so `j`/`k`
  // selection moves do not re-render PageHeader, SearchPanel, tabs or toolbar.
  const hasAnyFoundOrHidden = counts.found + counts.hidden > 0;
  // Until the first read says whether any job is saved, the two actions
  // that need one hold their place, so Daily run does not jump sideways
  // when they arrive. A failed read drops them, as before.
  const actionsPending = firstRead && list.loading;
  const pageHeader = useMemo(
    () => (
      <PageHeader
        actions={
          <>
            {actionsPending ? (
              <span
                aria-hidden="true"
                className="skeleton block h-8 w-36 shrink-0 rounded-(--radius-button)"
                data-header-action-placeholder
              />
            ) : null}
            {list.countsKnown && hasAnyFoundOrHidden && <SourceLeadsButton />}
            <DailyRunControl />
            <RescoreSavedJobs
              ref={previewSelected}
              onSelectedQueued={handleSelectedQueued}
              onOpenAiSettings={handleOpenAiSettings}
              available={!review && list.countsKnown && hasAnyFoundOrHidden}
            />
            {actionsPending && !review ? (
              <span
                aria-hidden="true"
                className="skeleton block h-8 w-44 shrink-0 rounded-(--radius-button)"
                data-header-action-placeholder
              />
            ) : null}
          </>
        }
        description="Search your job sites, then shortlist the jobs worth a resume."
        title="Find jobs"
      />
    ),
    [
      actionsPending,
      handleOpenAiSettings,
      handleSelectedQueued,
      hasAnyFoundOrHidden,
      list.countsKnown,
      review,
    ],
  );
  const pausedRetry = paused?.retry ?? false;
  const searchPanel = useMemo(
    () => (
      <SearchPanel
        error={searchError}
        onDismissError={clearSearchError}
        onRescoreMissingStale={openMissingStaleRescore}
        onRetry={pausedRetry ? handleRetrySearch : undefined}
        onStart={submitSearch}
        onSiteTotal={setSiteTotal}
        onStop={stopSearch}
        siteTotal={siteTotal}
        starting={starting}
        status={status}
        statusApart={statusBesideTabs}
      />
    ),
    [
      clearSearchError,
      handleRetrySearch,
      openMissingStaleRescore,
      pausedRetry,
      searchError,
      siteTotal,
      starting,
      status,
      statusBesideTabs,
      stopSearch,
      submitSearch,
    ],
  );
  return { pageHeader, searchPanel };
}

export function useFindTabs(input: {
  route: ReturnType<typeof useFindRoute>;
  scope: ReturnType<typeof useSourceView>;
  searchControls: ReturnType<typeof useSearchStartControls>;
  width: ReturnType<typeof useFindScreenWidth>;
  searchError: ReturnType<typeof useFindSearchError>;
  results: ReturnType<typeof useFindResults>;
  search: ReturnType<typeof useFindSearch>;
  emptyState: ReturnType<typeof useFindEmptyState>;
  topActions: ReturnType<typeof useFindTopActions>;
}) {
  const { status } = input.route;
  const { stage } = input.scope;
  const { siteTotal } = input.searchControls;
  const { statusBesideTabs } = input.width;
  const { searchError, clearSearchError } = input.searchError;
  const { list } = input.results;
  const { openMissingStaleRescore } = input.search;
  const { counts, firstRowsComing } = input.emptyState;
  const { handleStageChange } = input.topActions;

  const tabsRow = useMemo(() => {
    const tabOptions: SegmentedControlOption<TriageStage>[] = TABS.map(
      (tab) => {
        // "Found 0" is not true while a first search brings rows in: the count
        // is not known yet, and says so with the same "–" as an unread count.
        const known = list.countsKnown && !(tab === "found" && firstRowsComing);
        return {
          value: tab,
          ...(tab === "shortlisted" && {
            title:
              "Shows Shortlisted › To review. Approved jobs are in Shortlisted › Approved.",
          }),
          label: (
            <span className="flex items-center gap-1.5">
              {STAGE_LABEL[tab]}
              <CountFigure
                className="text-foreground-muted"
                count={counts[tab]}
                known={known}
                slot={`find-jobs:${tab}`}
              />
            </span>
          ),
          ariaLabel: `${STAGE_LABEL[tab]}, ${countWords(counts[tab], known)}`,
        };
      },
    );
    return (
      // One fixed 32px row: the tabs as tall as the 32px status actions
      // (Shortlisted's compact tabs), so plain status text, Stop scoring and
      // Retry scoring all sit on one centre line and the list below never
      // moves as scoring starts and stops (K2, D4).
      <div className="flex h-8 min-w-0 shrink-0 items-center gap-x-4">
        <SegmentedControl
          className="h-8 shrink-0"
          label="Which jobs"
          variant="tabs"
          onValueChange={handleStageChange}
          options={tabOptions}
          value={stage}
        />
        {statusBesideTabs ? (
          <SearchStatus
            // Stay on one crisp row beside the tabs at >=960px (never flip to a
            // second row mid-search and trigger CLS); compact recovery buttons
            // and short FitText candidates keep everything single-line.
            className="h-8 flex-1 flex-nowrap"
            error={searchError}
            noSites={siteTotal === 0}
            onDismissError={clearSearchError}
            onRescoreMissingStale={openMissingStaleRescore}
            status={status}
          />
        ) : null}
      </div>
    );
  }, [
    clearSearchError,
    counts.found,
    counts.shortlisted,
    counts.hidden,
    firstRowsComing,
    handleStageChange,
    list.countsKnown,
    openMissingStaleRescore,
    searchError,
    siteTotal,
    stage,
    status,
    statusBesideTabs,
  ]);
  return { tabsRow };
}
