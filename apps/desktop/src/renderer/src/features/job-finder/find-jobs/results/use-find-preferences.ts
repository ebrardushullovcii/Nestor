import {
  PICKY_MIN_FIT,
  SavedJobReviewSchema,
  type JobFilterInput,
  type JobSort,
  type SavedJobReview,
  type TriageStage,
} from "@nestor/contracts";
import { useCallback, useMemo, useRef, useState } from "react";
import { readListView } from "../../lists/windowing/use-list-continuity";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";
import { type PostingDateChoice } from "./find-scope-controls";
import { type RescoreSelection } from "../fit/rescore-saved-jobs";
import type { useFindRoute } from "../use-find-route";

// Hold the cutoff fixed while paging, selecting all and acting on that selection.
// Found's list filters never change the settings for a new search or Daily.
export function postingWindow(
  choice: PostingDateChoice,
): JobFilterInput["posted"] {
  if (choice === "all") return undefined;
  if (choice === "undated") return "undated";
  const edge = new Date(
    Date.now() - (choice === "week" ? 7 : 30) * 86_400_000,
  ).toISOString();
  return choice === "older" ? { before: edge } : { since: edge };
}
function readFindView() {
  const initial = readListView("discovery");
  const view = initial?.view;
  const sorts = view?.sortByStage as
    | Partial<Record<TriageStage, JobSort>>
    | undefined;
  const sort = (stage: TriageStage, fallback: JobSort) => {
    const choice = sorts?.[stage];
    return choice && SORTS[stage].includes(choice) ? choice : fallback;
  };
  const date = view?.date;
  const choice: PostingDateChoice =
    date === "week" ||
    date === "month" ||
    date === "older" ||
    date === "undated"
      ? date
      : "all";
  const stage: TriageStage =
    view?.stage === "shortlisted" || view?.stage === "hidden"
      ? view.stage
      : "found";
  return {
    initial,
    stage,
    choice,
    sortByStage: {
      found: sort("found", "best_fit"),
      shortlisted: sort("shortlisted", "recent"),
      hidden: sort("hidden", "recent"),
    },
    text: typeof view?.text === "string" ? view.text.slice(0, 200) : "",
    reviewText:
      typeof view?.reviewText === "string" ? view.reviewText.slice(0, 200) : "",
    latestOnly: view?.latestOnly === true,
  };
}

/**
 * The fit floor the person chose ("Any fit" is null), kept across restarts.
 * Untouched, the floor follows the last search's pickiness; a search with
 * another pickiness puts it back to that.
 */
export interface FloorChoice {
  fitFloor: number | null;
  floorTouched: boolean;
}
export const FLOOR_KEY = "nestor.find-jobs.fit-floor";
export const REVIEW_KEY = "nestor.find-jobs.saved-review";

function readReview(stage: TriageStage) {
  if (stage !== "found") return undefined;
  try {
    return SavedJobReviewSchema.safeParse(
      window.localStorage.getItem(REVIEW_KEY),
    ).data;
  } catch {
    return undefined;
  }
}
function readFloor(): FloorChoice {
  try {
    const saved = JSON.parse(
      window.localStorage.getItem(FLOOR_KEY) ?? "null",
    ) as Partial<FloorChoice> | null;
    if (
      typeof saved?.floorTouched === "boolean" &&
      (saved.fitFloor === null || typeof saved.fitFloor === "number")
    )
      return { fitFloor: saved.fitFloor, floorTouched: saved.floorTouched };
  } catch {
    // An unreadable choice falls back to the search's own floor.
  }
  return { fitFloor: null, floorTouched: false };
}

export const SORTS: Record<TriageStage, readonly JobSort[]> = {
  found: ["best_fit", "newest", "posted"],
  shortlisted: ["recent", "best_fit", "posted"],
  hidden: ["recent", "best_fit", "newest"],
};
export function useFindPreferences() {
  const [remembered] = useState(readFindView);
  const [normalStage, setStage] = useState<TriageStage>(remembered.stage);
  const [normalReview, setReview] = useState<SavedJobReview | undefined>(() =>
    readReview(remembered.stage),
  );
  const previewSelected = useRef<RescoreSelection>(null);
  const [sortByStage, setSortByStage] = useState(remembered.sortByStage);
  const [normalText, setNormalText] = useState(remembered.text);
  // A match in an old explanation or a description can disappear under
  // Found's title/company/location filter. Keep that filter intact for Back.
  const [reviewText, setReviewText] = useState(remembered.reviewText);
  const [postingDate, setPostingDate] = useState<{
    choice: PostingDateChoice;
    filter: JobFilterInput["posted"];
  }>(() => ({
    choice: remembered.choice,
    filter: postingWindow(remembered.choice),
  }));
  const [latestOnly, setLatestOnly] = useState(remembered.latestOnly);
  const [companyFilter, setCompanyFilter] = useState<string | null>(null);
  const clearCompanyFilter = useCallback(() => setCompanyFilter(null), []);
  const handleFilterCompany = useCallback((company: string) => {
    const trimmed = company.trim();
    if (trimmed) setCompanyFilter(trimmed);
  }, []);
  const clearDates = useCallback(() => {
    setLatestOnly(false);
    setPostingDate({ choice: "all", filter: undefined });
  }, []);
  // Resolve the link before the very first list read or viewport report.
  return {
    remembered,
    normalStage,
    setStage,
    normalReview,
    setReview,
    previewSelected,
    sortByStage,
    setSortByStage,
    normalText,
    setNormalText,
    reviewText,
    setReviewText,
    postingDate,
    setPostingDate,
    latestOnly,
    setLatestOnly,
    companyFilter,
    setCompanyFilter,
    clearCompanyFilter,
    handleFilterCompany,
    clearDates,
  };
}

export function useSourceView(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
}) {
  const { navigate, status, searchParams, navigationKey } = input.route;
  const {
    normalStage,
    setStage,
    normalReview,
    setReview,
    normalText,
    setNormalText,
    reviewText,
    setReviewText,
    postingDate,
    latestOnly,
  } = input.preferences;

  // Source links have their own query and never overwrite the previous view.
  const scoped = searchParams.has("source");
  const sourceIds = useMemo(
    () => (scoped ? searchParams.getAll("source").filter(Boolean) : undefined),
    [scoped, searchParams],
  );
  const sourceKey = scoped ? navigationKey : null;
  const [sourceView, setSourceView] = useState<{
    key: string;
    text: string;
    review: SavedJobReview;
  }>({ key: navigationKey, text: "", review: "all" });
  if (scoped && sourceView.key !== navigationKey)
    setSourceView({ key: navigationKey, text: "", review: "all" });
  const stage = scoped ? "found" : normalStage;
  const review = scoped ? sourceView.review : normalReview;
  const showDates = stage === "found" && !scoped;
  const posted = showDates ? postingDate.filter : undefined;
  const searchId = showDates && latestOnly ? status.search?.id : undefined;
  const dateFiltered = Boolean(posted || searchId);
  const text = scoped
    ? sourceView.text
    : normalReview
      ? reviewText
      : normalText;
  const setText = useCallback(
    (value: string) => {
      if (scoped) setSourceView((view) => ({ ...view, text: value }));
      else if (normalReview) setReviewText(value);
      else setNormalText(value);
    },
    [normalReview, scoped],
  );
  const leaveSources = useCallback(() => {
    if (scoped)
      void navigate(JOB_FINDER_ROUTE_PATHS.discovery, { replace: true });
  }, [navigate, scoped]);
  const clearSourceFilter = useCallback(() => {
    setStage("found");
    setReview(review);
    setReviewText(text);
    leaveSources();
  }, [leaveSources, review, setReview, setReviewText, setStage, text]);
  const changeReview = useCallback(
    (next: SavedJobReview | undefined) => {
      if (scoped && next) {
        setSourceView((view) => ({ ...view, review: next }));
        return;
      }
      if (scoped) {
        setStage("found");
        leaveSources();
      }
      setReview(next);
    },
    [leaveSources, scoped],
  );
  return {
    scoped,
    sourceIds,
    sourceKey,
    stage,
    review,
    showDates,
    posted,
    searchId,
    dateFiltered,
    text,
    setText,
    leaveSources,
    clearSourceFilter,
    changeReview,
  };
}

export function useFindFloor(input: {
  route: ReturnType<typeof useFindRoute>;
  scope: ReturnType<typeof useSourceView>;
}) {
  const { status } = input.route;
  const { review } = input.scope;

  const lastPicky = status.search?.settings.picky ?? "balanced";
  const [{ fitFloor, floorTouched }, setFloorChoice] =
    useState<FloorChoice>(readFloor);
  // Before any search there is no fit to filter by: the list starts on Any
  // fit, so a first search that finds only stretch jobs still shows them.
  const normalFloor = floorTouched
    ? fitFloor
    : status.loaded && status.search === null
      ? null
      : PICKY_MIN_FIT[lastPicky];
  const floor = review ? null : normalFloor;
  const chooseFloor = useCallback((fitFloor: number | null) => {
    setFloorChoice({ fitFloor, floorTouched: true });
  }, []);
  const lastPickyRef = useRef(lastPicky);
  lastPickyRef.current = lastPicky;
  return {
    fitFloor,
    floorTouched,
    setFloorChoice,
    normalFloor,
    floor,
    chooseFloor,
    lastPickyRef,
  };
}
