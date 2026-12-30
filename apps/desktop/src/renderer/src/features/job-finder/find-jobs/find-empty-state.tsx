import type {
  JobStageCounts,
  SavedJobReview,
  TriageStage,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useMemo } from "react";
import { AskAssistantButton } from "../shared/ask-assistant-button";
import { pausedSearch } from "../shared/paused-search";
import { describeEmptyJobs } from "./describe-empty-jobs";
import { emptyFitReason, useEmptyFitSummary } from "./empty-fit";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./use-find-preferences";
import type { useFindResults } from "./use-find-results";
import type { useFindRoute } from "./use-find-route";
import type { useFindSearch, useSearchStartControls } from "./use-find-search";

export function useFindEmptyState(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  searchControls: ReturnType<typeof useSearchStartControls>;
  results: ReturnType<typeof useFindResults>;
  search: ReturnType<typeof useFindSearch>;
}) {
  const { navigate, status } = input.route;
  const { setReviewText, companyFilter, clearCompanyFilter, clearDates } =
    input.preferences;
  const { scoped, stage, review, dateFiltered, text, setText, changeReview } =
    input.scope;
  const { floor, chooseFloor } = input.fit;
  const { siteTotal } = input.searchControls;
  const { list } = input.results;
  const { resumePendingFit } = input.search;

  const counts = list.counts;
  // The screen's first read, before any count is known. Its placeholders
  // paint at once; later tab and filter switches keep the short wait.
  const firstRead = !list.countsKnown;
  const running = status.search?.state === "running";
  // A search paused on an AI refusal brings no rows until it carries on:
  // the list says why and what happens next instead of skeleton rows.
  const paused = pausedSearch(status);
  // A first search with nothing found yet: rows are on their way, so the
  // list shows skeleton rows rather than an empty message.
  const firstRowsComing =
    counts.found === 0 && stage === "found" && searchHasWork(running, paused);

  const emptyFit =
    stage === "found" &&
    !dateFiltered &&
    floor !== null &&
    !text.trim() &&
    !list.loading &&
    list.total === 0 &&
    counts.found > 0;
  const fitSummary = useEmptyFitSummary(emptyFit, floor, list.rows);
  const fitReason = emptyFitReason(fitSummary, floor);
  const filtered =
    text.trim() !== "" ||
    Boolean(companyFilter) ||
    (stage === "found" && floor !== null);
  // Jobs that left Found (here, in the chat or on another screen) mean the
  // search has run; "No jobs yet" is only true when no stage has any.
  const sortedJobs =
    counts.shortlisted + counts.hidden + counts.resume + counts.applied;
  // Before any job was found there is no job to pick: the list (its one
  // explanation and action) takes the width, with no "Pick a job" pane.
  const noJobsYet = firstSearchEmpty({
    stage,
    list,
    counts,
    sortedJobs,
    running,
    paused,
    text,
  });
  const showEmptyState =
    list.rows.length === 0 && !list.loading && !firstRowsComing;

  const empty = useMemo(() => {
    if (!showEmptyState) return null;
    const emptyMessage = describeEmptyJobs({
      dateFiltered,
      counts,
      scoped,
      review,
      stage,
      text,
      paused,
      status,
      sortedJobs,
      siteTotal,
      filtered,
      total: list.total,
      companyFilter,
      floor,
      emptyFit,
      fitReason,
    });
    return (
      <div className="grid justify-items-center gap-3 text-center text-(length:--text-description) text-foreground-soft">
        <p className="font-medium text-foreground">{emptyMessage[0]}</p>
        {emptyMessage[1] ? <p>{emptyMessage[1]}</p> : null}
        <div className="flex flex-wrap justify-center gap-2">
          {renderEmptySearchActions({
            stage,
            found: counts.found,
            paused,
            navigate,
            emptyFit,
            running,
            status,
            resumePendingFit,
            fitReason,
            setReviewText,
            changeReview,
            review,
            text,
          })}
          {renderEmptyFilterActions({
            dateFiltered,
            counts,
            clearDates,
            companyFilter,
            text,
            total: list.total,
            clearCompanyFilter,
            setText,
            review,
            changeReview,
            filtered,
            stage,
            chooseFloor,
          })}
        </div>
      </div>
    );
  }, [
    changeReview,
    chooseFloor,
    clearCompanyFilter,
    clearDates,
    companyFilter,
    counts.found,
    counts[stage],
    dateFiltered,
    emptyFit,
    filtered,
    fitReason.detail,
    fitReason.eligibility,
    fitReason.unconfirmed,
    floor,
    list.total,
    navigate,
    paused,
    resumePendingFit,
    review,
    running,
    scoped,
    setText,
    showEmptyState,
    siteTotal,
    sortedJobs,
    stage,
    status.fitChecking,
    status.fitRunning,
    status.fitWaitingOnApply,
    status.progress?.failed,
    status.progress?.needsYou,
    status.search?.state,
    text,
  ]);
  return { counts, firstRead, paused, firstRowsComing, noJobsYet, empty };
}

function searchHasWork(
  running: boolean,
  paused: ReturnType<typeof pausedSearch>,
) {
  return running && !paused;
}

function renderEmptySearchActions(input: {
  stage: TriageStage;
  found: number;
  paused: ReturnType<typeof pausedSearch>;
  navigate: ReturnType<typeof useFindRoute>["navigate"];
  emptyFit: boolean;
  running: boolean;
  status: ReturnType<typeof useFindRoute>["status"];
  resumePendingFit: () => void;
  fitReason: ReturnType<typeof emptyFitReason>;
  setReviewText: (text: string) => void;
  changeReview: (review: SavedJobReview | undefined) => void;
  review: SavedJobReview | undefined;
  text: string;
}) {
  const {
    stage,
    found,
    paused,
    navigate,
    emptyFit,
    running,
    status,
    resumePendingFit,
    fitReason,
    setReviewText,
    changeReview,
  } = input;
  return (
    <>
      {stage === "found" && found === 0 && paused?.accountStep ? (
        <Button
          onClick={() => void navigate("/job-finder/actions")}
          size="sm"
          type="button"
        >
          Open Needs you
        </Button>
      ) : null}
      {emptyFit &&
      !running &&
      status.fitRunning === false &&
      (status.fitChecking ?? 0) > 0 &&
      !status.fitWaitingOnApply ? (
        <Button onClick={resumePendingFit} size="sm" type="button">
          Score {(status.fitChecking ?? 0).toLocaleString()}
        </Button>
      ) : null}
      {emptyFit && fitReason.unconfirmed ? (
        <Button
          onClick={() => {
            setReviewText("");
            changeReview("unconfirmed");
          }}
          size="sm"
          type="button"
        >
          Review unclear eligibility
        </Button>
      ) : null}
      {emptyFit && fitReason.eligibility ? (
        <Button
          onClick={() => {
            void navigate(
              "/job-finder/profile?section=preferences&focus=work-eligibility",
            );
          }}
          size="sm"
          type="button"
        >
          Check where you can work
        </Button>
      ) : null}
      {renderFindSitesForEmptyList(input)}
    </>
  );
}

function renderEmptyFilterActions(input: {
  dateFiltered: boolean;
  counts: JobStageCounts;
  clearDates: () => void;
  companyFilter: string | null;
  text: string;
  total: number;
  clearCompanyFilter: () => void;
  setText: (text: string) => void;
  review: SavedJobReview | undefined;
  changeReview: (review: SavedJobReview | undefined) => void;
  filtered: boolean;
  stage: TriageStage;
  chooseFloor: (floor: number | null) => void;
}) {
  const {
    dateFiltered,
    counts,
    clearDates,
    companyFilter,
    text,
    total,
    clearCompanyFilter,
    setText,
    review,
    changeReview,
    filtered,
    stage,
    chooseFloor,
  } = input;
  return dateFiltered && counts.found > 0 ? (
    <Button onClick={clearDates} size="sm" type="button" variant="outline">
      Clear date filters
    </Button>
  ) : companyFilter && text.trim() !== "" && total === 0 ? (
    <>
      <Button
        onClick={clearCompanyFilter}
        size="sm"
        type="button"
        variant="outline"
      >
        Show all employers
      </Button>
      <Button
        onClick={() => setText("")}
        size="sm"
        type="button"
        variant="outline"
      >
        Clear filter
      </Button>
    </>
  ) : companyFilter && total === 0 ? (
    <Button
      onClick={clearCompanyFilter}
      size="sm"
      type="button"
      variant="outline"
    >
      Show all employers
    </Button>
  ) : text.trim() !== "" && total === 0 ? (
    <Button
      onClick={() => setText("")}
      size="sm"
      type="button"
      variant="outline"
    >
      Clear filter
    </Button>
  ) : review && review !== "all" && counts.found > 0 ? (
    <Button
      onClick={() => changeReview("all")}
      size="sm"
      type="button"
      variant="outline"
    >
      Review all fits
    </Button>
  ) : filtered && total === 0 && counts[stage] > 0 ? (
    <Button
      onClick={() => chooseFloor(null)}
      size="sm"
      type="button"
      variant="outline"
    >
      Show all {counts[stage].toLocaleString()}
    </Button>
  ) : null;
}

function firstSearchEmpty(input: {
  stage: TriageStage;
  list: ReturnType<typeof useFindResults>["list"];
  counts: JobStageCounts;
  sortedJobs: number;
  running: boolean;
  paused: ReturnType<typeof pausedSearch>;
  text: string;
}) {
  const { stage, list, counts, sortedJobs, running, paused, text } = input;
  return (
    stage === "found" &&
    list.countsKnown &&
    !list.loading &&
    counts.found === 0 &&
    sortedJobs === 0 &&
    !searchHasWork(running, paused) &&
    !text.trim()
  );
}
function renderFindSitesForEmptyList(
  input: Parameters<typeof renderEmptySearchActions>[0],
) {
  const { stage, review, text, running, paused, emptyFit, found } = input;
  return stage === "found" &&
    !review &&
    !text.trim() &&
    !running &&
    !paused &&
    (emptyFit || found === 0) ? (
    <AskAssistantButton
      label="Find sites with Assistant"
      prompt="Find job sites for my target roles and the places I can actually work. Use my profile, existing sites and search results to identify gaps. Check current openings and hiring locations on employer pages and relevant boards. Show me verified new options and why they fit before adding any."
    />
  ) : null;
}
