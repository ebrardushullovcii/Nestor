import { HintTip } from "@renderer/components/ui/tooltip";
import {
  JobSearchSettingsSchema,
  JOB_FIT_BANDS,
  SavedJobReviewSchema,
  PICKY_MIN_FIT,
  type JobDetail,
  type JobFilterInput,
  type JobRow,
  type JobSearchSettings,
  type JobSort,
  type SavedJobReview,
  type TriageStage,
} from "@nestor/contracts";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { readListView, useListContinuity } from "../job-lists/use-list-continuity";
import { linkedJobOrder } from "../job-lists/linked-job-order";
import { emptyFitReason, useEmptyFitSummary } from "./empty-fit";

import { Button } from "@renderer/components/ui/button";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { useToast } from "@renderer/components/ui/toast";
import { SourceLeadsButton } from "@renderer/features/job-finder/components/source-leads";
import { AskAssistantButton } from "@renderer/features/job-finder/assistant/ask-assistant-button";
import { openUrlInJobFinderBrowser } from "@renderer/features/job-finder/components/open-outside-links";
import { JOB_FINDER_ROUTE_PATHS, savedJobHref } from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import {
  KeptRouteVisibilityContext,
  useEffectWhileKeptRouteShown,
} from "@renderer/features/job-finder/lib/kept-route-visibility";
import {
  ListDetailLayout,
  ListPane,
  ListRowSkeleton,
  NO_SELECTION,
  STAGE_LABEL,
  clearSelected,
  formatCount,
  isSelecting,
  isStackedLayout,
  plural,
  prefetchJobDetails,
  prepareListRowTransition,
  stepSelectAll,
  toSelectionInput,
  toggleSelection,
  useJobList,
  useListKeys,
  useSelectAllCount,
  type ListSelection,
  CountFigure,
  countWords,
  besideList,
} from "@renderer/features/job-lists";

import { takeFirstSearchRequest } from "./first-search";
import {
  FIND_JOBS_FILTER_SELECTOR,
  FindJobsRow,
  FindJobsToolbar,
  describeFloor,
  type PostingDateChoice,
} from "./find-jobs-list";
import { JobDetailPane } from "./job-detail-pane";
import { SearchPanel, SearchStatus } from "./search-panel";
import { TRIAGE_ACTIONS, type TriageAction } from "./triage-actions";
import { useSearchStatus } from "./use-search-status";
import { pausedSearch } from "./paused-search";
import { RescoreSavedJobs, type RescoreSelection } from "./rescore-saved-jobs";
import { DailyRunControl } from "./daily-run-control";
import { useAssistantListView } from "../job-lists/use-assistant-list-view";
import { useAssistantContextSource } from "../job-finder/assistant/assistant-provider";

const TABS: readonly TriageStage[] = ["found", "shortlisted", "hidden"];
const PRIORITIZE_FIT_WINDOW = 36;
/** How long the open row stays out of view before "Show in list" appears. */
const ACTIVE_ROW_LEFT_VIEW_DELAY_MS = 220;

// Hold the cutoff fixed while paging, selecting all and acting on that selection.
// Found's list filters never change the settings for a new search or Daily.
function postingWindow(choice: PostingDateChoice): JobFilterInput["posted"] {
  if (choice === "all") return undefined;
  if (choice === "undated") return "undated";
  const edge = new Date(Date.now() - (choice === "week" ? 7 : 30) * 86_400_000).toISOString();
  return choice === "older" ? { before: edge } : { since: edge };
}
const SORTS: Record<TriageStage, readonly JobSort[]> = {
  found: ["best_fit", "newest", "posted"],
  shortlisted: ["recent", "best_fit", "posted"],
  hidden: ["recent", "best_fit", "newest"],
};

function describe(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/u,
        "",
      )
    : "Something went wrong.";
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
interface FloorChoice {
  fitFloor: number | null;
  floorTouched: boolean;
}
const FLOOR_KEY = "nestor.find-jobs.fit-floor";
const REVIEW_KEY = "nestor.find-jobs.saved-review";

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

/**
 * One part of the list summary ("5 of 11 jobs", "Show all", "New in latest
 * search"). The parts wrap as whole items, and each one after the first
 * carries its " · " in the column gap before it. The summary line clips
 * everything left of its own edge, so a part that starts a wrapped line
 * never shows a dot in front of it, and no line ends in one. The text stays
 * in the DOM, so the summary still reads "5 jobs · Show all".
 */
function SummaryPart(props: {
  children: ReactNode;
  className?: string;
  first?: boolean;
}) {
  return (
    <span
      className={
        props.className
          ? `relative max-w-full ${props.className}`
          : "relative max-w-full"
      }
    >
      {props.first ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-full flex w-3.5 items-center justify-center select-none"
        >
          {" · "}
        </span>
      )}
      {props.children}
    </span>
  );
}

// The gap is the separator's room (w-3.5). The 4px pad keeps a left-edge
// link's focus outline inside the clip, while a leading dot (centred 7px out)
// falls outside it.
// One flowing line of parts: the counts, then the list's own toggles. They
// share a line when it has room and wrap part by part when it does not; a
// wrapped part's leading " · " falls outside the clip at the left edge.
const SUMMARY_LINE_CLASS =
  "-ml-1 flex flex-wrap items-center gap-x-3.5 gap-y-0.5 pl-1 [clip-path:inset(-8px_-8px_-8px_0)]";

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

/** The pickiness a fit floor stands for; null for a floor of its own. */
function pickyForFloor(
  floor: number | null,
): JobSearchSettings["picky"] | null {
  for (const [picky, min] of Object.entries(PICKY_MIN_FIT))
    if (min === floor) return picky as JobSearchSettings["picky"];
  return null;
}

/** Recent moves for Undo, kept across the same remount. */
const rememberedMoves: { current: { moveId: number; label: string }[] } = {
  current: [],
};

/**
 * Find jobs: choose a few things, search, and triage what comes in. Jobs
 * appear as a search finds them; shortlist, hide or move them back with a
 * click or a key, one at a time or all at once, and Undo any move.
 */
export function FindJobsScreen() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const status = useSearchStatus();
  const [searchParams] = useSearchParams();
  const navigationKey = useLocation().key;
  const [remembered] = useState(readFindView);
  const [normalStage, setStage] = useState<TriageStage>(remembered.stage);
  const [normalReview, setReview] = useState<SavedJobReview | undefined>(
    () => readReview(remembered.stage),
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
  }>(() => ({ choice: remembered.choice, filter: postingWindow(remembered.choice) }));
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
  // Source links have their own query and never overwrite the previous view.
  const scoped = searchParams.has("source");
  const sourceIds = useMemo(
    () => scoped ? searchParams.getAll("source").filter(Boolean) : undefined,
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
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  // Restored review scopes can exclude the job last open in normal Found.
  // Resolve the first matching job before offering a single-job re-score.
  const [activeId, setActiveId] = useState<number | null>(null);
  // Another filter in the same tab keeps the open job drawn beside the rows
  // still shown; the new list's first job opens once its rows arrive.
  const [openFirst, setOpenFirst] = useState(false);
  // Stacked (beside a docked assistant on a narrow window), the details
  // open as a sheet over the list when the person opens a row.
  const [sheetOpen, setSheetOpen] = useState(false);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  // `?job=<id>`, or its `?jobId=<id>` alias used by other screens' links.
  const linkedJob = scoped
    ? 0
    : Number(searchParams.get("job") ?? searchParams.get("jobId") ?? "");
  const [linkedRow, setLinkedRow] = useState<{ id: number; stage: TriageStage } | null>(null);
  const firstJobId = linkedRow?.stage === stage && !text && !review && !dateFiltered
    ? linkedRow.id
    : null;
  const [starting, setStarting] = useState(false);
  // Sites turned on in Profile, once the search card has read them.
  const [siteTotal, setSiteTotal] = useState<number | null>(null);
  // The screen's width decides where the search's status line goes: in the
  // card under its choices (narrow), or beside the tabs (from the card's
  // one-row width, 48rem).
  const [statusBesideTabs, setStatusBesideTabs] = useState(false);
  const screen = useRef<HTMLDivElement | null>(null);
  const getScroller = useCallback(() => screen.current?.querySelector<HTMLElement>("[data-list-scroll-region]"), []);
  const screenObserver = useRef<ResizeObserver | null>(null);
  const screenRef = useCallback((node: HTMLDivElement | null) => {
    screen.current = node;
    screenObserver.current?.disconnect();
    screenObserver.current = null;
    if (!node) return;
    setStatusBesideTabs(node.clientWidth >= 960);
    if (typeof ResizeObserver === "undefined") return;
    screenObserver.current = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      if (width > 0) setStatusBesideTabs(width >= 960);
    });
    screenObserver.current.observe(node);
  }, []);
  const [searchError, setSearchError] = useState<string | null>(null);
  const clearSearchError = useCallback(() => setSearchError(null), []);
  const undoStack = rememberedMoves;

  const sort = sortByStage[stage];
  const filter = useMemo<JobFilterInput>(() => ({
    stage,
    text,
    ...(companyFilter ? { company: companyFilter } : {}),
    ...(posted ? { posted } : {}),
    ...(searchId ? { searchId } : {}),
    ...(review ? { review } : {}),
    ...(sourceIds ? { sourceIds } : {}),
    minFit: stage === "found" ? floor : null,
  }), [stage, text, companyFilter, posted, searchId, review, sourceIds, floor]);
  const filterKey = useMemo(() => JSON.stringify(filter), [filter]);
  const listFilter = useMemo(
    () => ({ ...filter, sort, ...(firstJobId ? { firstJobId } : {}) }),
    [filter, sort, firstJobId],
  );
  // The saved search supplies the initial fit filter. Querying with a guess
  // first can show the wrong jobs, then clear the whole list for a second read.
  const storeList = useJobList(
    listFilter,
    {
      waitingForFilter:
        stage === "found" &&
        (latestOnly || (!review && !floorTouched)) &&
        !status.loaded &&
        !status.readFailed,
    },
  );
  const { rows, pinned: pinnedLink } = useMemo(
    () => linkedJobOrder(storeList.rows, firstJobId, sort, storeList.nextCursor !== null),
    [storeList.rows, firstJobId, sort, storeList.nextCursor],
  );
  const list = rows === storeList.rows ? storeList : { ...storeList, rows };
  const {
    selectedCount,
    counting,
    total: matching,
    totalCapped,
  } = useSelectAllCount({
    // A running search moves the count; read it again as the tab grows.
    key: `${filterKey}:${list.counts[stage]}`,
    selection,
    total: list.total,
    totalCapped: list.totalCapped,
    count: () =>
      window.nestor.jobs
        .run("count_jobs", filter)
        .then((result) => result.total),
  });
  const visibility = useContext(KeptRouteVisibilityContext);
  // The job the screen opened by itself (the list's first row), whether the
  // person has since picked or used the open job (a row, its details), and
  // whether the list is scrolled to its top.
  const autoOpenedId = useRef<number | null>(null);
  const personPicked = useRef(false);
  const listAtTop = useRef(true);
  const visibleRows = useRef<readonly JobRow[]>([]);
  const revealActiveRef = useRef<() => void>(null);
  const [activeRowInView, setActiveRowInViewNow] = useState(true);
  // "Show in list" waits until the open row has been out of view for a
  // moment. A live rescore re-sorts the rows, and the window drawn for one
  // or two frames can miss the open row while it stays on screen: flipping
  // at once flashed the button for ~67ms (D2, D4). Back in view is at once.
  const rowLeftViewTimer = useRef<number | undefined>(undefined);
  const setActiveRowInView = useCallback((inView: boolean) => {
    if (inView) {
      if (rowLeftViewTimer.current !== undefined) {
        window.clearTimeout(rowLeftViewTimer.current);
        rowLeftViewTimer.current = undefined;
      }
      setActiveRowInViewNow(true);
      return;
    }
    if (rowLeftViewTimer.current !== undefined) return;
    rowLeftViewTimer.current = window.setTimeout(() => {
      rowLeftViewTimer.current = undefined;
      setActiveRowInViewNow(false);
    }, ACTIVE_ROW_LEFT_VIEW_DELAY_MS);
  }, []);
  useEffect(
    () => () => {
      if (rowLeftViewTimer.current !== undefined)
        window.clearTimeout(rowLeftViewTimer.current);
    },
    [],
  );
  const lastFitView = useRef("");
  // The list hook clears the previous query's rows in a layout effect.
  // Never send those outgoing review rows as the next normal viewport.
  const previousReview = useRef(review);
  // Commit the first rows with their active job. Waiting for a passive
  // effect painted “Pick a job” and only requested details on a second
  // commit. A review change can still be showing the outgoing rows.
  if (openFirst && !list.loading) {
    setOpenFirst(false);
    const first = list.rows[0]?.id ?? null;
    autoOpenedId.current = first;
    personPicked.current = false;
    if (first !== activeId) setActiveId(first);
  } else if (openFirst && list.holdExpired && activeId !== null) {
    // A slow read lets the held rows go: the open job goes with them.
    setActiveId(null);
  } else if (
    activeId === null &&
    !list.loading &&
    previousReview.current === review &&
    list.rows[0]
  ) {
    autoOpenedId.current = list.rows[0].id;
    personPicked.current = false;
    setActiveId(list.rows[0].id);
  } else if (
    // The first job opened by itself (nobody picked it) stays the first
    // row while a search or fit check re-sorts the list under a list still
    // scrolled to its top. Otherwise the details showed a job that had
    // sunk out of view, with no highlighted row on screen.
    activeId !== null &&
    activeId === autoOpenedId.current &&
    !personPicked.current &&
    listAtTop.current &&
    !list.loading &&
    !list.stale &&
    previousReview.current === review &&
    selection.ids.size === 0 &&
    !selection.all &&
    list.rows[0] &&
    list.rows[0].id !== activeId &&
    !visibility.isHidden()
  ) {
    autoOpenedId.current = list.rows[0].id;
    setActiveId(list.rows[0].id);
  }
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // A press or key on a row or in the details means the person is working
  // with the open job: it no longer follows the list's first row.
  useEffect(() => {
    const root = screen.current;
    if (!root) return undefined;
    const onPersonInput = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("[data-list-row-id], [data-detail-sheet-panel]")
      )
        personPicked.current = true;
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.hasAttribute("data-list-scroll-region")
      )
        listAtTop.current = target.scrollTop < 8;
    };
    root.addEventListener("pointerdown", onPersonInput, true);
    root.addEventListener("keydown", onPersonInput, true);
    root.addEventListener("scroll", onScroll, true);
    return () => {
      root.removeEventListener("pointerdown", onPersonInput, true);
      root.removeEventListener("keydown", onPersonInput, true);
      root.removeEventListener("scroll", onScroll, true);
    };
  }, []);
  const reportFitViewNow = useCallback((ids: number[]) => {
    const key = ids.join(",");
    if (key === lastFitView.current) return;
    lastFitView.current = key;
    void window.nestor.jobs.run("prioritize_fit", { ids }).catch(() => {
      if (key === lastFitView.current) lastFitView.current = "";
    });
  }, []);
  const pendingFitView = useRef<{
    ids: number[];
    frame: number | undefined;
    timer: number | undefined;
  } | null>(null);
  const cancelScheduledFitView = useCallback(() => {
    const scheduled = pendingFitView.current;
    if (!scheduled) return;
    pendingFitView.current = null;
    if (scheduled.frame !== undefined)
      window.cancelAnimationFrame(scheduled.frame);
    if (scheduled.timer !== undefined) window.clearTimeout(scheduled.timer);
  }, []);
  const reportFitView = useCallback(
    (ids: number[], immediate = false) => {
      cancelScheduledFitView();
      if (immediate || ids.length === 0) {
        reportFitViewNow(ids);
        return;
      }
      const pending: {
        ids: number[];
        frame: number | undefined;
        timer: number | undefined;
      } = {
        ids,
        frame: undefined,
        timer: undefined,
      };
      pendingFitView.current = pending;
      const flush = () => {
        if (pendingFitView.current !== pending) return;
        pendingFitView.current = null;
        if (!visibility.isHidden()) reportFitViewNow(pending.ids);
      };
      if (typeof window.requestAnimationFrame === "function") {
        pending.frame = window.requestAnimationFrame(() => {
          pending.frame = undefined;
          pending.timer = window.setTimeout(flush, 0);
        });
      } else {
        pending.timer = window.setTimeout(flush, 0);
      }
    },
    [cancelScheduledFitView, reportFitViewNow, visibility],
  );
  const prioritizeVisible = useCallback(
    (rows: readonly JobRow[], defer = false) => {
      // Visibility belongs to the list, including review and loading states
      // where fit prioritization is suspended. The range excludes overscan.
      visibleRows.current = rows;
      const currentActiveId = activeIdRef.current;
      if (rows.length > 0) {
        setActiveRowInView(
          currentActiveId === null || rows.some((row) => row.id === currentActiveId),
        );
      }
      if (review || previousReview.current || list.loading) {
        reportFitView([], true);
        return;
      }
      if (visibility.isHidden()) return;
      const ids = rows
        .filter((row) => row.id !== currentActiveId)
        .map((row) => row.id);
      if (currentActiveId !== null) ids.unshift(currentActiveId);
      reportFitView(ids.slice(0, PRIORITIZE_FIT_WINDOW), !defer);
    },
    [list.loading, reportFitView, review, setActiveRowInView, visibility],
  );
  const handleVisibleRows = useCallback(
    (rows: readonly JobRow[]) =>
      prioritizeVisible(rows, lastFitView.current !== ""),
    [prioritizeVisible],
  );
  useEffect(() => {
    if (visibleRows.current.length > 0)
      prioritizeVisible(visibleRows.current, true);
  }, [activeId, prioritizeVisible]);
  useEffectWhileKeptRouteShown(() => {
    prioritizeVisible(visibleRows.current, false);
    return () => reportFitView([], true);
  }, [reportFitView]);
  const actions = TRIAGE_ACTIONS[stage];

  // A new list starts with nothing ticked (still in select mode, if it was)
  // and its first job open. Another filter, date or text in the same tab
  // keeps the open job drawn while the rows still shown are replaced, so
  // the details never blank for a frame; the first new row opens with them.
  const listScope = useRef<string | null>(null);
  useEffect(() => {
    setSelection(clearSelected);
    const pinned = review ? null : firstJobId;
    const scope = JSON.stringify([stage, review ?? null, sourceKey, firstJobId]);
    const sameList = listScope.current === scope;
    listScope.current = scope;
    if (firstJobId === null) setLinkedRow(null);
    setSheetOpen(pinned !== null);
    if (sameList && !review && pinned === null) {
      setOpenFirst(true);
      return;
    }
    setOpenFirst(false);
    setActiveId(pinned);
  }, [stage, text, companyFilter, floor, review, sourceKey, posted, searchId, firstJobId]);
  // When the open job leaves this tab from outside the screen (the Assistant
  // moved it, or another window did), the one after it opens, or nothing when
  // the tab is empty, as a move on this screen does. A linked job that isn't
  // among the loaded rows stays open.
  const shownRows = useRef<readonly JobRow[]>([]);
  const verifyingActiveId = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const activeCheckStateRef = useRef({ activeId, stage, rows: list.rows });
  activeCheckStateRef.current = { activeId, stage, rows: list.rows };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      verifyingActiveId.current = null;
    };
  }, []);
  useEffect(() => {
    // The outgoing page can still be rendered when this effect runs. Let
    // the incoming page choose its own first row, even if no row was open.
    if (previousReview.current !== review) {
      previousReview.current = review;
      shownRows.current = [];
      verifyingActiveId.current = null;
      return;
    }
    const before = shownRows.current;
    // Rows held from the previous filter are not this list's: its first
    // rows choose their own open job (`openFirst`).
    shownRows.current = list.loading ? [] : list.rows;
    if (list.loading || activeId === null || before === list.rows) return;
    const at = before.findIndex((row) => row.id === activeId);
    if (at < 0 && !review) return;
    if (list.rows.some((row) => row.id === activeId)) {
      if (verifyingActiveId.current === activeId) {
        verifyingActiveId.current = null;
      }
      return;
    }
    const still = new Set(list.rows.map((row) => row.id));
    const next =
      before.slice(at + 1).find((row) => still.has(row.id)) ??
      list.rows[Math.min(at, list.rows.length - 1)];
    if (list.nextCursor === null && (review || list.rows.length === 0)) {
      verifyingActiveId.current = null;
      setActiveId(next?.id ?? null);
      return;
    }
    // When more rows exist past the loaded prefix (or a live Search/Fit
    // refresh re-sorted rows above the open job), verify the job actually
    // left this tab before replacing `activeId`.
    if (verifyingActiveId.current === activeId) return;
    const checkId = activeId;
    const checkStage = stage;
    const fallbackId = next?.id ?? null;
    verifyingActiveId.current = checkId;
    void window.nestor.jobs
      .run("get_job", { id: checkId })
      .then((job) => {
        if (verifyingActiveId.current === checkId) {
          verifyingActiveId.current = null;
        }
        if (!mountedRef.current) return;
        const current = activeCheckStateRef.current;
        if (current.activeId !== checkId || current.stage !== checkStage) return;
        if (job && job.stage === checkStage) return;
        if (current.rows.some((row) => row.id === checkId)) return;
        const nextRow =
          (fallbackId !== null
            ? current.rows.find((row) => row.id === fallbackId)
            : undefined) ??
          current.rows[Math.max(0, Math.min(at, current.rows.length - 1))];
        setActiveId((id) => (id === checkId ? (nextRow?.id ?? null) : id));
      })
      .catch(() => {
        if (verifyingActiveId.current === checkId) {
          verifyingActiveId.current = null;
        }
      });
  }, [activeId, list.loading, list.nextCursor, list.rows, review, stage]);

  // Prefetch adjacent job details after the active frame paints so keyboard
  // triage (`j`/`k` and next-after-hide/shortlist) hits the cache on frame 0
  // without prefetch IPCs competing with the current keystroke's paint.
  useEffect(() => {
    if (list.loading || activeId === null || list.rows.length === 0) return;
    if (visibility.isHidden()) return;
    const index = list.rows.findIndex((row) => row.id === activeId);
    if (index < 0) return;
    const targets = [
      list.rows[index + 1]?.id,
      list.rows[index + 2]?.id,
      list.rows[index + 3]?.id,
      list.rows[index - 1]?.id,
      list.rows[index - 2]?.id,
    ];
    let timer: number | undefined;
    const run = () => {
      if (!visibility.isHidden()) prefetchJobDetails(targets);
    };
    if (typeof window.requestAnimationFrame === "function") {
      const frame = window.requestAnimationFrame(() => {
        timer = window.setTimeout(run, 0);
      });
      return () => {
        window.cancelAnimationFrame(frame);
        if (timer !== undefined) window.clearTimeout(timer);
      };
    }
    timer = window.setTimeout(run, 0);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeId, list.loading, list.rows, visibility]);
  useAssistantListView(scoped ? null : searchParams.get("jobs"), {
    requestId: navigationKey,
    setSelection,
    current: { stage, text, minFit: floor, sort: sortByStage[stage] },
    applyView(view) {
      const nextStage = view.stage ?? stage;
      if (!TABS.includes(nextStage as TriageStage)) return false;
      const targetStage = nextStage as TriageStage;
      const changed =
        dateFiltered ||
        Boolean(review) ||
        targetStage !== stage ||
        (view.text !== undefined && view.text !== text) ||
        (view.minFit !== undefined && view.minFit !== floor);
      setReview(undefined);
      clearDates();
      setStage(targetStage);
      if (view.text !== undefined) setNormalText(view.text);
      if (view.minFit !== undefined) chooseFloor(view.minFit);
      if (view.sort)
        setSortByStage((current) => ({
          ...current,
          [targetStage]: view.sort!,
        }));
      return changed;
    },
  });

  // `?job=<id>` opens that job in its tab, so a link or the Assistant can
  // point at one job. Track each navigation key once so hiding and returning
  // to the same history entry never overrides a row picked since arrival,
  // while a fresh link to the same URL still applies. Every kept-alive filter
  // that could hide it (search text, review, dates and Latest search, an
  // employer, a fit floor above its score) is cleared on arrival.
  const handledLinkedJobKey = useRef<string | null>(null);
  const linkFloorRef = useRef(normalFloor);
  linkFloorRef.current = normalFloor;
  useEffectWhileKeptRouteShown(() => {
    if (!Number.isSafeInteger(linkedJob) || linkedJob <= 0) return;
    const requestKey = `${navigationKey}:${linkedJob}`;
    if (handledLinkedJobKey.current === requestKey) return;
    handledLinkedJobKey.current = requestKey;
    let live = true;
    let settled = false;
    void window.nestor.jobs.run("get_job", { id: linkedJob }).then((job) => {
      if (!live) return;
      settled = true;
      if (!job) {
        showToast({ title: "That saved job is no longer available.", tone: "warning" });
        return;
      }
      if (job.stage === "applied" || job.stage === "resume") {
        void navigate(savedJobHref(job.id, job.stage), { replace: true });
        return;
      }
      personPicked.current = true;
      setLinkedRow({ id: job.id, stage: job.stage });
      setReview(undefined);
      clearDates();
      setCompanyFilter(null);
      const linkFloor = linkFloorRef.current;
      if (
        job.stage === "found" &&
        linkFloor !== null &&
        (job.fitScore === null || job.fitScore < linkFloor)
      )
        setFloorChoice({ fitFloor: null, floorTouched: true });
      setActiveId(job.id);
      setSheetOpen(true);
      setStage(job.stage);
      setNormalText("");
    }).catch((error: unknown) => {
      if (live) {
        settled = true;
        showToast({ title: describe(error), tone: "warning" });
      }
    });
    return () => {
      live = false;
      if (!settled && handledLinkedJobKey.current === requestKey) {
        handledLinkedJobKey.current = null;
      }
    };
  }, [linkedJob, navigationKey, clearDates, navigate, showToast]);

  useListContinuity({
    name: "discovery",
    initial: searchParams.size ? null : remembered.initial,
    disabled: scoped,
    view: {
      stage,
      sortByStage,
      text: normalText,
      reviewText,
      review: normalReview,
      date: postingDate.choice,
      latestOnly,
    },
    sheet: sheetOpen,
    openSheet: () => setSheetOpen(true),
    getScroller,
    activeId,
    activate: setActiveId,
    list,
  });
  useEffect(() => {
    if (normalReview) window.localStorage.setItem(REVIEW_KEY, normalReview);
    else window.localStorage.removeItem(REVIEW_KEY);
  }, [normalReview]);
  useEffect(() => {
    window.localStorage.setItem(
      FLOOR_KEY,
      JSON.stringify({ fitFloor, floorTouched }),
    );
  }, [fitFloor, floorTouched]);

  const latest = useRef({ list, selection, activeId, filter, stage });
  latest.current = { list, selection, activeId, filter, stage };
  useAssistantContextSource("find-jobs", () => {
    const { list, selection, activeId, filter } = latest.current;
    return {
      screen: "discovery",
      focus:
        activeId === null
          ? null
          : {
              kind: "job",
              id: String(activeId),
              label:
                list.rows.find((row) => row.id === activeId)?.title ?? null,
            },
      list: {
        listKind: "jobs",
        selectedIds: selection.all ? [] : [...selection.ids].map(String),
        displayedIds: list.rows.map((row) => String(row.id)),
        filteredIds: [],
        totalFilteredCount: list.total,
        filterSummary: JSON.stringify({
          ...filter,
          allSelected: selection.all,
          except: selection.all ? [...selection.ids] : [],
        }),
        campaignId: null,
      },
    };
  });

  const undo = useCallback(
    async (entry?: { moveId: number; label: string }) => {
      const target = entry ?? undoStack.current.pop();
      if (!target) {
        showToast({ id: "find-jobs-undo", title: "Nothing to undo" });
        return;
      }
      undoStack.current = undoStack.current.filter(
        (item) => item.moveId !== target.moveId,
      );
      try {
        const result = await window.nestor.jobs.run("undo_move", {
          moveId: target.moveId,
        });
        showToast({
          id: "find-jobs-move",
          title:
            result.moved > 0
              ? `Put ${plural(result.moved, "job")} back`
              : "Those jobs had already moved",
          ...(result.moved > 0 ? { tone: "success" as const } : {}),
        });
      } catch (error) {
        showToast({ title: describe(error), tone: "warning" });
      }
      void latest.current.list.refresh();
    },
    [showToast],
  );

  const move = useCallback(
    async (action: TriageAction, onlyActive = false) => {
      const { list, selection, activeId, filter } = latest.current;
      const ticked = onlyActive ? null : toSelectionInput(selection, filter);
      const input = ticked ?? (activeId !== null ? { ids: [activeId] } : null);
      if (!input) return;
      const moved =
        "filter" in input
          ? (id: number) => !(input.except ?? []).includes(id)
          : (id: number) => input.ids.includes(id);
      // The next job to open is the first one after the last that leaves.
      const rows = list.rows;
      const lastIndex = rows.reduce(
        (found, row, index) => (moved(row.id) ? index : found),
        -1,
      );
      const next =
        rows.slice(lastIndex + 1).find((row) => !moved(row.id)) ??
        [...rows].reverse().find((row) => !moved(row.id));
      prepareListRowTransition(next?.id ?? null, { skipScroll: true });
      list.removeRows(moved);
      setActiveId(next?.id ?? null);
      if (ticked) setSelection(NO_SELECTION);
      // A move that empties a filtered list takes the filter away too, so
      // the person is not left on "No jobs match" with jobs still waiting.
      if (
        (latest.current.filter.text ?? "").trim() !== "" &&
        !list.rows.some((row) => !moved(row.id)) &&
        list.nextCursor === null
      )
        setText("");
      try {
        const result = await window.nestor.jobs.run("move_jobs", {
          selection: input,
          to: action.to,
        });
        if (result.moveId === null) {
          void list.refresh();
          return;
        }
        const entry = {
          moveId: result.moveId,
          label: `${action.done} ${plural(result.moved, "job")}`,
        };
        undoStack.current = [...undoStack.current.slice(-19), entry];
        showToast({
          id: "find-jobs-move",
          title: entry.label,
          tone: "success",
          action: { label: "Undo", onClick: () => void undo(entry) },
        });
      } catch (error) {
        showToast({ title: describe(error), tone: "warning" });
        void list.refresh();
      }
    },
    [showToast, undo, setText],
  );

  // The list's fit floor is the one fit control on this screen; a search
  // records it as how picky it was, so the two can never disagree.
  const floorRef = useRef(normalFloor);
  floorRef.current = normalFloor;
  const startSearch = useCallback(
    async (chosen: JobSearchSettings) => {
      const settings: JobSearchSettings = {
        ...chosen,
        picky: pickyForFloor(floorRef.current) ?? chosen.picky,
      };
      setStarting(true);
      setSearchError(null);
      try {
        await window.nestor.jobs.run("start_search", settings);
        leaveSources();
        setReview(undefined);
        setStage("found");
        // A search that changes how picky it is brings its own fit floor.
        if (settings.picky !== lastPickyRef.current)
          setFloorChoice({ fitFloor: null, floorTouched: false });
      } catch (error) {
        setSearchError(describe(error));
      } finally {
        setStarting(false);
      }
    },
    [leaveSources],
  );
  const retrySearch = useCallback(async () => {
    setStarting(true);
    setSearchError(null);
    try {
      await window.nestor.jobs.run("keep_reading", {});
    } catch (error) {
      setSearchError(describe(error));
    } finally {
      setStarting(false);
    }
  }, []);
  const submitSearch = useCallback(
    (settings: JobSearchSettings) => {
      takeFirstSearchRequest();
      void startSearch(settings);
    },
    [startSearch],
  );
  const stopSearch = useCallback(() => {
    void window.nestor.jobs.run("stop_search", {}).catch((error: unknown) => {
      setSearchError(describe(error));
    });
  }, []);
  const openMissingStaleRescore = useCallback(() => {
    previewSelected.current?.({ scope: "missing_and_stale" });
  }, []);
  const resumePendingFit = useCallback(() => {
    setSearchError(null);
    void window.nestor.jobs.run("retry_fit", {}).catch((error: unknown) => {
      setSearchError(describe(error));
    });
  }, []);

  // Finishing guided setup starts the first search, if none has run.
  useEffectWhileKeptRouteShown(() => {
    if (scoped) return;
    if ((!status.loaded && !status.readFailed) || !takeFirstSearchRequest())
      return;
    if (status.readFailed) {
      setSearchError(
        "Couldn’t load search status. Press Search to start your search.",
      );
    } else if (status.search === null && siteTotal !== 0) {
      void startSearch(JobSearchSettingsSchema.parse({}));
    }
  }, [
    scoped,
    siteTotal,
    startSearch,
    status.loaded,
    status.readFailed,
    status.search,
  ]);

  const activate = useCallback((id: number) => {
    // A row picked while the next filter's rows load stays open.
    setOpenFirst(false);
    setActiveId(id);
    // Only a stacked layout covers the list with the details, and a press in
    // select mode ticks rows instead.
    if (!isSelecting(latest.current.selection) && isStackedLayout())
      setSheetOpen(true);
  }, []);
  const toggle = useCallback((id: number, shiftKey: boolean) => {
    setSelection((current) =>
      toggleSelection(current, id, shiftKey, latest.current.list.rows),
    );
  }, []);

  const listKeyActions = useMemo(
    () =>
      Object.fromEntries(
        actions.map((action) => [action.key, () => void move(action)]),
      ),
    [actions, move],
  );
  useListKeys({
    rows: list.rows,
    activeId,
    setActiveId,
    toggle,
    selectAll: () =>
      setSelection((current) =>
        stepSelectAll(
          current,
          latest.current.list.rows,
          latest.current.list.nextCursor === null &&
            !latest.current.list.totalCapped &&
            latest.current.list.rows.length >= latest.current.list.total,
        ),
      ),
    clearSelection: () => setSelection(NO_SELECTION),
    undo: () => void undo(),
    open: (id) =>
      void window.nestor.jobs.run("get_job", { id }).then((job) => {
        if (job) openUrlInJobFinderBrowser(job.url);
      }),
    actions: listKeyActions,
    loadMore: () => void list.loadMore(),
    filterSelector: FIND_JOBS_FILTER_SELECTOR,
  });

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
    stage === "found" && running && !paused && counts.found === 0;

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
  const noJobsYet =
    stage === "found" &&
    list.countsKnown &&
    !list.loading &&
    counts.found === 0 &&
    sortedJobs === 0 &&
    (!running || paused !== null) &&
    !text.trim();
  const showEmptyState =
    list.rows.length === 0 && !list.loading && !firstRowsComing;
  const empty = useMemo(() => {
    if (!showEmptyState) return null;
    const emptyMessage =
      dateFiltered && counts.found > 0
        ? [
            "No jobs match these filters",
            "Keep your other filters and include jobs from all dates and searches.",
          ]
        : scoped && review === "all" && !text.trim()
          ? [
              "No saved jobs from these sites in Found",
              "This view includes all dates. Shortlisted and hidden jobs stay in their tabs.",
            ]
          : review && !text.trim() && counts.found > 0
            ? review === "new_good"
              ? [
                  "No newly good fits yet",
                  `Jobs appear here when their score rises from below ${JOB_FIT_BANDS.good} to Good fit or better.`,
                ]
              : review === "unconfirmed"
                ? [
                    "No open eligibility questions in these results",
                    "This view shows jobs whose latest saved assessment leaves a location or work requirement unclear.",
                  ]
                : [
                    "No fit changes yet",
                    "Select jobs in All fits and re-score them to compare their scores and reasons.",
                  ]
            : stage === "found" && counts.found === 0
              ? paused
                ? [`Search paused: ${paused.reason}`, paused.next]
                : (status.progress?.failed ?? 0) > 0 ||
                    (status.search?.state === "failed" &&
                      !status.progress?.needsYou)
                  ? [
                      "Some sites could not be read",
                      "Open What each site found above to see why, fix their URLs or search again.",
                    ]
                  : (status.progress?.needsYou ?? 0) > 0
                    ? [
                        "Some sites need you",
                        "Open Needs you to sign in or finish verification, then retry those sites.",
                      ]
                    : sortedJobs > 0
                      ? [
                          "All caught up",
                          "There are no jobs left to sort in Found.",
                        ]
                      : siteTotal === 0
                        ? [
                            "Add a job site first",
                            "Add a careers page or job board above, or ask the Assistant to find sites for your profile.",
                          ]
                        : [
                            "No jobs yet",
                            "Pick how to search above and press Search.",
                          ]
              : filtered && list.total === 0
                ? [
                    companyFilter && text.trim() !== ""
                      ? `No ${STAGE_LABEL[stage].toLowerCase()} jobs at ${companyFilter} matching “${text.trim()}”`
                      : companyFilter
                        ? `No ${STAGE_LABEL[stage].toLowerCase()} jobs at ${companyFilter}`
                        : text.trim() === "" && stage === "found" && floor !== null
                          ? `No found jobs at ${describeFloor(floor).toLowerCase()} or better`
                          : `No ${STAGE_LABEL[stage].toLowerCase()} jobs match “${text.trim()}”`,
                    emptyFit ? fitReason.detail : null,
                  ]
                : [
                    stage === "shortlisted"
                      ? "Nothing shortlisted"
                      : "Nothing hidden",
                    stage === "shortlisted"
                      ? "Press S on a job in Found."
                      : "Jobs you hide, and ones a search skipped, show up here.",
                  ];
    return (
      <div className="grid justify-items-center gap-3 text-center text-(length:--text-description) text-foreground-soft">
        <p className="font-medium text-foreground">{emptyMessage[0]}</p>
        {emptyMessage[1] ? <p>{emptyMessage[1]}</p> : null}
        <div className="flex flex-wrap justify-center gap-2">
          {stage === "found" && counts.found === 0 && paused?.accountStep ? (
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
          {stage === "found" &&
          !review &&
          !text.trim() &&
          !running &&
          !paused &&
          (emptyFit || counts.found === 0) ? (
            <AskAssistantButton
              label="Find sites with Assistant"
              prompt="Find job sites for my target roles and the places I can actually work. Use my profile, existing sites and search results to identify gaps. Check current openings and hiring locations on employer pages and relevant boards. Show me verified new options and why they fit before adding any."
            />
          ) : null}
          {dateFiltered && counts.found > 0 ? (
            <Button
              onClick={clearDates}
              size="sm"
              type="button"
              variant="outline"
            >
              Clear date filters
            </Button>
          ) : companyFilter && text.trim() !== "" && list.total === 0 ? (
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
          ) : companyFilter && list.total === 0 ? (
            <Button
              onClick={clearCompanyFilter}
              size="sm"
              type="button"
              variant="outline"
            >
              Show all employers
            </Button>
          ) : text.trim() !== "" && list.total === 0 ? (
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
          ) : filtered && list.total === 0 && counts[stage] > 0 ? (
            <Button
              onClick={() => chooseFloor(null)}
              size="sm"
              type="button"
              variant="outline"
            >
              Show all {counts[stage].toLocaleString()}
            </Button>
          ) : null}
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

  // The list's scope in plain words, on the row under its tools:
  // "5 of 11 jobs · 6 below good fit · Show all".
  const unscoredNow =
    review || dateFiltered || text.trim() || totalCapped || list.belowFloorCapped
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
  const summary = useMemo(() => {
    const unscored = scope.unscored;
    const matchingText = `${scope.matching.toLocaleString()}${totalCapped ? "+" : ""}`;
    // The list read caps its below-floor count at 1,000. "1,000+ below good
    // fit" under a near-empty list hid where thousands of jobs went. Without
    // a text, date or review filter every found job not listed is either
    // below the floor or not scored yet, and the stage count is exact, so
    // the line says that exact number instead of the cap.
    const exactRest =
      list.belowFloorCapped &&
      !review &&
      !dateFiltered &&
      !text.trim() &&
      !totalCapped &&
      scope.found > scope.matching
        ? scope.found - scope.matching
        : null;
    const floorScope =
      stage === "found" && floor !== null
        ? {
            below: exactRest ?? scope.below,
            belowText:
              exactRest !== null
                ? exactRest.toLocaleString()
                : `${scope.below.toLocaleString()}${list.belowFloorCapped ? "+" : ""}`,
            belowIncludesUnscored: exactRest !== null,
            // "of all found" only without a text filter, which counts apart.
            ofAll: !dateFiltered && !text.trim() && scope.found > scope.matching,
            unscored,
          }
        : null;
    const checkingFit =
      (status.fitChecking ?? 0) - (status.fitRechecking ?? 0);
    const recheckingFit = status.fitRechecking ?? 0;
    const scopeText = floorScope?.ofAll
      ? `${matchingText} of ${scope.found.toLocaleString()} jobs`
      : `${matchingText} ${scope.matching === 1 ? "job" : "jobs"}`;
    const belowPart =
      floorScope && floorScope.below > 0 && floor !== null
        ? `${floorScope.belowText} below ${describeFloor(floor).toLowerCase()}${floorScope.belowIncludesUnscored ? " or not scored" : ""}`
        : null;
    const eligibilityReview =
      review === "new_good" && !list.loading && !list.error
        ? list.rows.filter((row) => row.eligibilityUnconfirmed)
        : [];
    const scopeParts = (parts: (string | null)[]) =>
      parts
        .filter((part): part is string => part !== null)
        .map((part, index) => (
          <SummaryPart first={index === 0} key={index}>
            {part}
          </SummaryPart>
        ));
    // Live fit progress is already rendered in the search status bar directly
    // above the list (`Checking fit for …`), so the list summary only notes
    // queued/deferred jobs when fit is idle/paused rather than repeating it.
    const fitStatus =
      status.fitRunning === false && checkingFit + recheckingFit > 0
        ? status.fitWaitingOnApply
          ? `${plural(checkingFit + recheckingFit, "job")} waiting to be scored (Apply active)`
          : `${plural(checkingFit + recheckingFit, "job")} waiting to be scored`
        : null;
    const hasLatestToggle =
      showDates && Boolean(status.search) && counts.found > 0;
    const hasReviewToggle = !review && stage === "found" && counts.found > 0;
    const hasActionRow =
      hasLatestToggle || Boolean(review) || hasReviewToggle || fitStatus !== null;
    return (
      <span className={SUMMARY_LINE_CLASS}>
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
        {pinnedLink ? <SummaryPart>First job opened from link</SummaryPart> : null}
        {hasActionRow ? (
          <span className="contents">
            {hasLatestToggle ? (
              <SummaryPart className="shrink-0">
                <Button
                  className="px-0 font-medium underline-offset-2"
                  data-find-jobs-latest
                  onClick={() => setLatestOnly((value) => !value)}
                  aria-pressed={latestOnly}
                  size="xs"
                  title="Filter by when Nestor first found the job, regardless of when the employer posted it"
                  type="button"
                  variant="link"
                >
                  {latestOnly
                    ? "Latest search only · Clear"
                    : "New in latest search"}
                </Button>
              </SummaryPart>
            ) : null}
            {review ? (
              <>
                <SummaryPart>
                  {review === "new_good"
                    ? `Rose to ${JOB_FIT_BANDS.good}+`
                    : review === "changes"
                      ? "Score or reasons changed"
                      : review === "unconfirmed"
                        ? "Eligibility unclear at any score"
                        : "All scores"}
                </SummaryPart>
                <SummaryPart>Browsing uses no AI</SummaryPart>
                {eligibilityReview.length > 0 ? (
                  <span
                    className="mt-1 flex basis-full flex-wrap items-center gap-x-2 gap-y-1"
                    data-review-eligibility
                  >
                    <span>
                      {eligibilityReview.length.toLocaleString()} with unclear
                      eligibility
                      {list.nextCursor ||
                      list.totalCapped ||
                      list.total > list.rows.length
                        ? ` among ${list.rows.length.toLocaleString()} loaded`
                        : ""}
                    </span>
                    <AskAssistantButton
                      label={`Check ${plural(eligibilityReview.length, "job")} with Assistant`}
                      mentions={eligibilityReview.map(
                        ({ id, title, company, location }) => ({
                          kind: "job",
                          id: String(id),
                          label: [company, title, location]
                            .filter(Boolean)
                            .join(" · ")
                            .slice(0, 300),
                        }),
                      )}
                      prompt="Can I work in each of the jobs attached to this message? Compare my location, relocation choices and work permission with current employer evidence, including hiring regions, time zones and onsite requirements. Distinguish confirmed matches, conflicts and anything still unclear. Give the reason and source for each role. Keep this research read-only."
                    />
                  </span>
                ) : null}
              </>
            ) : hasReviewToggle ? (
              <SummaryPart className="shrink-0">
                <Button
                  className="px-0 font-medium underline-offset-2"
                  onClick={() => {
                    setReviewText(normalText);
                    setReview("all");
                  }}
                  size="xs"
                  title="Search every fit level, full descriptions and past fit reasons without using AI"
                  type="button"
                  variant="link"
                >
                  Review saved jobs
                </Button>
              </SummaryPart>
            ) : null}
            {fitStatus === null ? null : (
              // Sized to its whole phrase (flex-auto, not flex-1's zero
              // basis): when it does not fit beside the toggles it wraps onto
              // its own line instead of shrinking to "Che…".
              <SummaryPart className="min-w-0 flex-auto">
                <span className="block" role="status">
                  {fitStatus}
                </span>
              </SummaryPart>
            )}
          </span>
        ) : null}
      </span>
    );
  }, [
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
  ]);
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

  const handleSelectedQueued = useCallback(() => setSelection(NO_SELECTION), []);
  const handleOpenAiSettings = useCallback(
    () => void navigate("/job-finder/settings#settings-ai-behavior"),
    [navigate],
  );
  const handleRetrySearch = useCallback(() => {
    void retrySearch();
  }, [retrySearch]);
  const handleStageChange = useCallback(
    (value: TriageStage) => {
      leaveSources();
      setReview(undefined);
      setCompanyFilter(null);
      setStage(value);
    },
    [leaveSources],
  );
  const [displayedJobId, setDisplayedJobId] = useState<number | null>(null);
  const isRowInList = useCallback(
    (id: number) => list.rows.some((row) => row.id === id),
    [list.rows],
  );
  const visualActiveId =
    activeId !== null && displayedJobId !== null && isRowInList(displayedJobId)
      ? displayedJobId
      : activeId;
  const activeRow = useMemo(
    () =>
      activeId !== null
        ? (list.rows.find((row) => row.id === activeId) ?? null)
        : null,
    [activeId, list.rows],
  );
  // A rescore can push the open job past the loaded prefix, where the list
  // has no index to reveal. Page only on request, keeping the current sort
  // and selection, and abandon the request if the person changes jobs/views.
  const [revealId, setRevealId] = useState<number | null>(null);
  useEffect(() => {
    if (revealId === null) return;
    if (
      revealId === activeId &&
      !list.loading &&
      !list.error &&
      !visibility.isHidden()
    ) {
      if (!activeRow && list.nextCursor !== null) {
        // The store publishes rows before releasing its in-flight page.
        // Let that read settle so a second page request isn't ignored.
        const frame = window.requestAnimationFrame(() => {
          if (!visibility.isHidden()) void list.loadMore();
        });
        return () => window.cancelAnimationFrame(frame);
      }
      if (activeRow) revealActiveRef.current?.();
      else showToast({ title: "This job is no longer in the filtered list." });
    }
    setRevealId(null);
    return undefined;
  }, [
    activeId,
    activeRow,
    list.error,
    list.loading,
    list.loadMore,
    list.nextCursor,
    revealId,
    showToast,
    visibility,
  ]);
  const showInList =
    !activeRowInView &&
    activeId !== null &&
    visualActiveId === activeId &&
    (activeRow || (list.nextCursor !== null && !list.loading && !list.error))
      ? () => {
          if (activeRow) revealActiveRef.current?.();
          else setRevealId(activeId);
        }
      : undefined;
  const [freshScores, setFreshScores] = useState<
    ReadonlyMap<
      number,
      { fitScore: number | null; fitStale: boolean; fitSummary: string | null }
    >
  >(() => new Map());
  const handleDetailLoaded = useCallback((loaded: JobDetail) => {
    const nextScore = loaded.fit?.score ?? loaded.fitScore;
    const nextStale = loaded.fitStale === true;
    const nextSummary = loaded.fit?.summary ?? loaded.fitSummary ?? null;
    setFreshScores((prev) => {
      const cur = prev.get(loaded.id);
      if (
        cur &&
        cur.fitScore === nextScore &&
        cur.fitStale === nextStale &&
        cur.fitSummary === nextSummary
      )
        return prev;
      const next = new Map(prev);
      if (next.size > 200) next.clear();
      next.set(loaded.id, {
        fitScore: nextScore,
        fitStale: nextStale,
        fitSummary: nextSummary,
      });
      return next;
    });
  }, []);
  const handleHideCompany = useCallback(
    async (company: string) => {
      const trimmed = company.trim();
      if (!trimmed) return;
      const currentFilter = latest.current.filter;
      try {
        const result = await window.nestor.jobs.run("move_jobs", {
          selection: {
            filter: { ...currentFilter, stage: "found", company: trimmed },
          },
          to: "hidden",
        });
        if (result.moveId === null || result.moved === 0) {
          void latest.current.list.refresh();
          return;
        }
        const entry = {
          moveId: result.moveId,
          label: `Hid ${plural(result.moved, "job")} from ${trimmed}`,
        };
        undoStack.current = [...undoStack.current.slice(-19), entry];
        showToast({
          id: "find-jobs-move",
          title: entry.label,
          tone: "success",
          action: { label: "Undo", onClick: () => void undo(entry) },
        });
        if (companyFilter?.toLowerCase() === trimmed.toLowerCase()) {
          setCompanyFilter(null);
        }
        void latest.current.list.refresh();
      } catch (error) {
        showToast({ title: describe(error), tone: "warning" });
      }
    },
    [companyFilter, showToast, undo, undoStack],
  );
  const handleDetailRescore = useCallback((id: number) => {
    previewSelected.current?.({ ids: [id] });
  }, []);
  const handleDetailMove = useCallback(
    (to: TriageStage) => {
      const action = TRIAGE_ACTIONS[latest.current.stage].find(
        (item) => item.to === to,
      );
      if (action) void move(action, true);
    },
    [move],
  );
  const handleListRetry = useCallback(() => {
    void latest.current.list.refresh();
  }, []);
  const handleListLoadMore = useCallback(() => {
    void latest.current.list.loadMore();
  }, []);
  const renderSkeletonRow = useCallback(
    (index: number) => <ListRowSkeleton index={index} lines={2} />,
    [],
  );
  const renderRow = useCallback(
    (row: JobRow, state: Parameters<typeof FindJobsRow>[0] extends infer P ? Omit<P, "row" | "onActivate" | "onToggle"> : never) => {
      const fresh = freshScores.get(row.id);
      const syncedRow =
        fresh &&
        (fresh.fitScore !== row.fitScore ||
          (row.fitStale === true && !fresh.fitStale))
          ? {
              ...row,
              ...(row.previousFitScore !== undefined
                ? {}
                : row.fitScore !== null && fresh.fitScore !== row.fitScore
                  ? { previousFitScore: row.fitScore }
                  : {}),
              fitScore: fresh.fitScore,
              fitStale: fresh.fitStale,
              fitSummary: fresh.fitSummary ?? row.fitSummary,
            }
          : row;
      return (
        <FindJobsRow
          {...state}
          onActivate={activate}
          onToggle={toggle}
          row={syncedRow}
        />
      );
    },
    [activate, freshScores, toggle],
  );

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
  const tabsRow = useMemo(() => {
    const tabOptions: SegmentedControlOption<TriageStage>[] = TABS.map(
      (tab) => {
        // "Found 0" is not true while a first search brings rows in: the count
        // is not known yet, and says so with the same "–" as an unread count.
        const known =
          list.countsKnown && !(tab === "found" && firstRowsComing);
        return {
          value: tab,
          ...(tab === "shortlisted" && {
            title: "Shows Shortlisted › To review. Approved jobs are in Shortlisted › Approved.",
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
  const listDetailState = useMemo(
    () => ({
      stage,
      text,
      minFit: floor,
      sort,
      selectedIds: [...selection.ids],
      all: selection.all,
    }),
    [floor, selection.all, selection.ids, sort, stage, text],
  );
  const listBeside = besideList(list);
  const listSheetOpen = sheetOpen && activeId !== null;
  const listDetailSheet = useMemo(
    () => ({ open: listSheetOpen, onClose: closeSheet }),
    [listSheetOpen, closeSheet],
  );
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
            variant={!review && index === 0 ? "primary" : "outline"}
          >
            {/* Named by scope, so it never reads as the open job's own
            move: "Shortlist 3", not a second "Shortlist". */}
            {counting ? action.verb : action.bulk(countText)}
          </Button>
        ))}
      </>
    );
  }, [actions, countText, counting, move, review, selectedCount]);
  const listToolbar = useMemo(
    () =>
      !review &&
      list.countsKnown &&
      counts[stage] === 0 &&
      !text.trim() &&
      !companyFilter ? null : (
        <FindJobsToolbar
          review={review}
          companyScope={
            companyFilter
              ? { company: companyFilter, clear: clearCompanyFilter }
              : undefined
          }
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
          sourceScope={
            sourceIds
              ? {
                  labels: searchParams.getAll("sourceLabel"),
                  clear: () => {
                    setStage("found");
                    setReview(review);
                    setReviewText(text);
                    leaveSources();
                  },
                }
              : undefined
          }
          fitFloor={
            stage === "found" && !review ? { floor: shownFloor, requested: floor } : null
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
      leaveSources,
      list.countsKnown,
      postingDate.choice,
      review,
      searchParams,
      setText,
      showDates,
      sort,
      sourceIds,
      stage,
      text,
    ],
  );

  return (
    <div
      // The same stable scrollbar lane and 12px top clearance as every other
      // route so top-row buttons stay clear of the shell header mask while
      // tighter band gaps (6px) still show six whole rows at 1280×720.
      className="flex h-full min-h-0 flex-col gap-1.5 overflow-y-auto pt-3 [scrollbar-gutter:stable]"
      ref={screenRef}
    >
      {pageHeader}
      {searchPanel}
      {/* Wide, the search's status line sits beside the tabs, in the room
          they leave, so the search card is one row and the list gets the
          height of a row more. */}
      {tabsRow}
      <ListDetailLayout
        detailId="find-jobs-list-detail"
        {...(noJobsYet
          ? { columnsClassName: "split:grid-cols-[minmax(0,1fr)]" }
          : {})}
        sheet={listDetailSheet}
        state={listDetailState}
        detail={
          noJobsYet ? null : (
            <JobDetailPane
              sourceIds={sourceIds}
              reviewText={review ? text : undefined}
              onRescore={handleDetailRescore}
              onDisplayedJobIdChange={setDisplayedJobId}
              onLoadedJob={handleDetailLoaded}
              fallbackRow={activeRow}
              isRowInList={isRowInList}
              onFilterCompany={handleFilterCompany}
              onHideCompany={
                stage === "found"
                  ? (company) => void handleHideCompany(company)
                  : undefined
              }
              onShowInList={showInList}
              actions={actions}
              jobId={activeId}
              bulkActive={selectedCount > 0}
              list={listBeside}
              listLoading={list.loading || firstRowsComing}
              firstRead={placeholderNow}
              onBack={closeSheet}
              onMove={handleDetailMove}
              stage={stage}
            />
          )
        }
        list={
          <ListPane
            immediatePlaceholder={placeholderNow}
            onVisibleRows={handleVisibleRows}
            revealActiveRef={revealActiveRef}
            activeId={visualActiveId}
            counting={counting}
            bulkActions={bulkActions}
            compact
            empty={displayed.empty}
            fillStacked
            hasMore={list.nextCursor !== null}
            label={`${STAGE_LABEL[stage]} jobs`}
            loading={list.loading}
            stale={list.stale}
            error={list.error}
            onRetry={handleListRetry}
            onLoadMore={handleListLoadMore}
            onSelectionChange={setSelection}
            pending={firstRowsComing}
            renderSkeletonRow={renderSkeletonRow}
            renderRow={renderRow}
            rows={list.rows}
            selectedCount={selectedCount}
            selection={selection}
            summary={displayed.summary}
            toolbar={listToolbar}
            total={matching}
            totalCapped={totalCapped}
            // A one-line title in a compact row: 6 + 20 + 2 + 20 + 6 + 1.
            estimatedRowHeight={56}
            variableRowHeight
            windowed
          />
        }
      />
    </div>
  );
}
