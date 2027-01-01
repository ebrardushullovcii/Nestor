import { type TriageStage } from "@nestor/contracts";
import { ListChecks } from "lucide-react";
import { useMemo } from "react";
import { CountFigure, STAGE_LABEL, countWords } from "../lists";
import { PageTabs, type PageTab } from "../shared/layout/page-tabs";
import { PageHeader } from "../shared/layout/page-header";
import { DailyRunControl } from "./daily/daily-run-control";
import type { useFindEmptyState } from "./results/find-empty-state";
import { RescoreSavedJobs } from "./fit/rescore-saved-jobs";
import { SearchPanel } from "./search/search-panel";
import type { useFindPreferences, useSourceView } from "./results/use-find-preferences";
import type { useFindResults } from "./results/use-find-results";
import type { useFindRoute } from "./use-find-route";
import { TABS } from "./use-find-route";
import type {
  useFindSearch,
  useFindSearchError,
  useSearchStartControls,
} from "./search/use-find-search";
import type { useFindTopActions } from "./use-find-top-actions";

export function useFindHeader(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  searchControls: ReturnType<typeof useSearchStartControls>;
  searchError: ReturnType<typeof useFindSearchError>;
  results: ReturnType<typeof useFindResults>;
  search: ReturnType<typeof useFindSearch>;
  emptyState: ReturnType<typeof useFindEmptyState>;
  topActions: ReturnType<typeof useFindTopActions>;
}) {
  const { status, stopScoring } = input.route;
  const { previewSelected, normalText, setReview, setReviewText } =
    input.preferences;
  const { review, stage } = input.scope;
  const { starting, siteTotal, setSiteTotal } = input.searchControls;
  const { searchError, clearSearchError } = input.searchError;
  const { list } = input.results;
  const { submitSearch, stopSearch, openMissingStaleRescore } = input.search;
  const { counts, firstRead, firstRowsComing, paused } = input.emptyState;
  const {
    handleStageChange,
    handleSelectedQueued,
    handleOpenAiSettings,
    handleRetrySearch,
  } = input.topActions;

  // Isolate upper screen chrome and toolbar from `activeId` changes so `j`/`k`
  // selection moves do not re-render PageHeader, SearchPanel, tabs or toolbar.
  const hasAnyFoundOrHidden = counts.found + counts.hidden > 0;
  // Until the first read says whether any job is saved, the menu
  // holds its place, so Daily run does not jump sideways
  // when they arrive. A failed read drops them, as before.
  const actionsPending = firstRead && list.loading;
  const pageHeader = useMemo(() => {
    const tabOptions: PageTab<TriageStage>[] = TABS.map((tab) => {
      // "Found 0" is not true while a first search brings rows in: the count
      // is not known yet, and says so with the same "–" as an unread count.
      const known = list.countsKnown && !(tab === "found" && firstRowsComing);
      return {
        value: tab,
        ...(tab === "shortlisted" && {
          title:
            "Shows Shortlisted › To review. Approved jobs are in Shortlisted › Approved.",
        }),
        label: STAGE_LABEL[tab],
        count: (
          <CountFigure
            className="text-foreground-muted"
            count={counts[tab]}
            known={known}
            slot={`find-jobs:${tab}`}
          />
        ),
        ariaLabel: `${STAGE_LABEL[tab]}, ${countWords(counts[tab], known)}`,
      };
    });
    return (
      <PageHeader
        actions={
          <>
            <DailyRunControl />
            <RescoreSavedJobs
              ref={previewSelected}
              onSelectedQueued={handleSelectedQueued}
              onOpenAiSettings={handleOpenAiSettings}
              reviewAction={
                !review && stage === "found" && counts.found > 0
                  ? {
                      label: "Review saved jobs",
                      icon: ListChecks,
                      title:
                        "Search every fit level, full descriptions and past fit reasons without using AI",
                      onSelect: () => {
                        setReviewText(normalText);
                        setReview("all");
                      },
                    }
                  : undefined
              }
              available={!review && list.countsKnown && hasAnyFoundOrHidden}
            />
            {actionsPending && !review ? (
              <span
                aria-hidden="true"
                className="skeleton block size-8 shrink-0 rounded-(--radius-button)"
                data-header-action-placeholder
              />
            ) : null}
          </>
        }
        tabs={
          <PageTabs
            label="Which jobs"
            onChange={handleStageChange}
            tabs={tabOptions}
            value={stage}
          />
        }
        description="Search your job sites, then shortlist the jobs worth a resume."
        title="Find jobs"
      />
    );
  }, [
    actionsPending,
    counts.found,
    counts.shortlisted,
    counts.hidden,
    firstRowsComing,
    handleStageChange,
    normalText,
    setReview,
    setReviewText,
    stage,
    handleOpenAiSettings,
    handleSelectedQueued,
    hasAnyFoundOrHidden,
    list.countsKnown,
    review,
    previewSelected,
  ]);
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
        onStopScoring={stopScoring}
        siteTotal={siteTotal}
        starting={starting}
        status={status}
        canFindMoreSites={list.countsKnown && hasAnyFoundOrHidden}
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
      hasAnyFoundOrHidden,
      list.countsKnown,
      stopScoring,
      stopSearch,
      submitSearch,
    ],
  );
  return { pageHeader, searchPanel };
}
