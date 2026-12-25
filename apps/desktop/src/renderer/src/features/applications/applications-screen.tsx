import { HintTip } from "@renderer/components/ui/tooltip";
import {
  TRACKER_QUIET_DAYS,
  TRACKER_STATUS_LABEL,
  matchesAssistantListView,
  trackerFilterStatusValues,
  trackerStatusValues,
  type TrackerFilter,
  type TrackerReplySource,
  type TrackerRow,
  type TrackerSort,
  type TrackerStatus,
  type TrackerStatusCounts,
  type TrackerView,
  type TrackerSelectionInput,
} from "@nestor/contracts";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
  FILTER_CHIP_XS_CLASS,
} from "@renderer/components/ui/chip";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  Columns3,
  Download,
  ListChecks,
  Loader2,
  MailCheck,
  Save,
  X,
} from "lucide-react";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Input } from "@renderer/components/ui/input";
import {
  Popover,
  type PopoverPlacement,
} from "@renderer/components/ui/popover";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { SelectableRow } from "@renderer/components/ui/selectable-row";
import { useToast } from "@renderer/components/ui/toast";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import { TrackerBadge } from "./tracker-badge";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import {
  useDetailSheet,
  clearSelected,
  countSelected,
  isSelected,
  isSelecting,
  LIST_ROW_SELECT_PAD_CLASS,
  ListDetailLayout,
  ListPane,
  ListReadError,
  ListRowCheck,
  listRowPlacement,
  NO_SELECTION,
  SELECTING,
  plural,
  stepSelectAll,
  toggleSelection,
  useListDetailRegionId,
  useListKeys,
  useRowPress,
  useStoreList,
  type ListKeys,
  type ListRowState,
  type ListSelection,
  CountFigure,
  countText,
  besideList,
} from "@renderer/features/job-lists";
import { cn } from "@renderer/lib/cn";

import { useAssistantContextSource } from "@renderer/features/job-finder/assistant/assistant-provider";
import { ListEmpty } from "@renderer/features/job-lists/list-empty";
import { useStageCounts } from "@renderer/features/job-lists/use-stage-counts";
import { JOB_FINDER_ROUTE_PATHS } from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { useLaunchReads } from "@renderer/features/job-finder/lib/launch-reads";
import { useAssistantTrackerView } from "@renderer/features/job-lists/use-assistant-list-view";

import {
  ApplicationDetail,
  useSetArchived,
  useSetStatus,
  useTrackerChangeToast,
} from "./application-detail";
import { ApplicationsBoard, BoardDetailSheet } from "./applications-board";
import {
  affectsTracker,
  countGroup,
  describeSince,
  shownGroups,
  describeDue,
  describeNext,
  describeStatus,
  formatDay,
  OPEN_STATUSES,
  STAGE_GROUPS,
} from "./tracker-format";
import { describeError } from "./use-application";
import { ReplyTracking, type ChangeScope } from "./reply-tracking";
import { useBoardCheckNoticeRow } from "./board-check-notice";
import { BoardOverflowCue } from "./board-overflow-cue";
import { NoticeStack } from "./notice-stack";
import { useReplyCheckNoticeRows } from "./reply-check-notice";
import { useReplyCheck } from "./use-reply-check";
import { savedFileToast } from "@renderer/features/job-finder/lib/saved-file-toast";
import { useLockedFrameUnscrolled } from "./use-locked-frame-unscrolled";
import { useRowEndRoom } from "./use-row-end-room";

type Layout = "list" | "board";
type Density = "compact" | "comfortable";
type Column = "status" | "since" | "applied" | "next" | "tags";

const COLUMN_LABEL: Record<Column, string> = {
  status: "Status",
  since: "Since",
  applied: "Applied",
  next: "Next",
  tags: "Tags",
};
const ALL_COLUMNS = Object.keys(COLUMN_LABEL) as Column[];
const PREFS_KEY = "nestor.applications.view";
const QUIET_DAYS = TRACKER_QUIET_DAYS;
const FILTER_ID = "applications-filter";

const EMPTY_COUNTS = Object.fromEntries(
  trackerFilterStatusValues.map((status) => [status, 0]),
) as TrackerStatusCounts;

interface Prefs {
  layout: Layout;
  density: Density;
  columns: Column[];
}

function readPrefs(): Prefs {
  const fallback: Prefs = {
    layout: "list",
    density: "compact",
    columns: ALL_COLUMNS,
  };
  try {
    const saved = JSON.parse(
      window.localStorage.getItem(PREFS_KEY) ?? "null",
    ) as Partial<Prefs> | null;
    return { ...fallback, ...saved };
  } catch {
    return fallback;
  }
}

type FilterState = TrackerFilter & { sort: TrackerSort };
const NO_FILTER: FilterState = {
  statuses: [],
  tag: null,
  company: null,
  text: "",
  due: false,
  quietForDays: null,
  archived: false,
  sort: "recent",
};

/**
 * Applications: every application from the moment Apply takes it, where it
 * stands, what is next, its replies, interviews, reminders and notes. A list
 * with columns, the details beside it, or a board by stage, a card's details
 * over its right side.
 */
export function ApplicationsScreen() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const setStatus = useSetStatus();
  const setArchived = useSetArchived();
  const showChange = useTrackerChangeToast();
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const [filter, setFilter] = useState<FilterState>(NO_FILTER);
  const [searchParams] = useSearchParams();
  const { key: navigationKey } = useLocation();
  const linked = Number(searchParams.get("jobId") ?? "");
  const hasLinkedJob = Number.isInteger(linked) && linked > 0;
  const [activeId, setActiveId] = useState<number | null>(() =>
    hasLinkedJob ? linked : null,
  );
  // On the board, details open only when a card is clicked.
  const [sheetOpen, setSheetOpen] = useState(false);
  // The list view's details, stacked beside a docked assistant, open as a
  // sheet over the list (the board has its own sheet above).
  const listSheet = useDetailSheet();
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  const [views, setViews] = useState<TrackerView[]>([]);
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
  const [naming, setNaming] = useState<string | null>(null);
  const [dueCount, setDueCount] = useState(0);
  // The quick filters' own counts, read with the follow-ups count, so every
  // chip in the bar says how many it holds (null until first read).
  const [activityCounts, setActivityCounts] = useState<{
    unconfirmed: number;
    recentReplies: number;
    quiet: number;
  } | null>(null);
  const [moving, setMoving] = useState(false);
  const query = filter;
  const groupId =
    STAGE_GROUPS.find(
      (group) =>
        group.statuses.length === filter.statuses.length &&
        group.statuses.every((status) => filter.statuses.includes(status)),
    )?.id ?? null;

  const list = useStoreList<
    TrackerRow,
    TrackerStatusCounts,
    {
      filter: FilterState;
      archivedCount?: number;
      matchingCounts?: TrackerStatusCounts;
    }
  >({
    key: JSON.stringify(query),
    refreshOn: affectsTracker,
    load: async ({ cursor, limit }) => ({
      ...(await window.nestor.tracker.run("list_applications", {
        ...query,
        cursor,
        limit,
      })),
      filter: query,
    }),
    emptyCounts: EMPTY_COUNTS,
  });
  const selectedCount = countSelected(selection, list.total);
  const archivedCount = list.archivedCount ?? 0;
  const selecting = isSelecting(selection);

  useEffect(() => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);

  const headerRef = useRef<HTMLDivElement>(null);
  useLockedFrameUnscrolled(headerRef);
  const sideLoadedRef = useRef(false);
  const sideDirtyRef = useRef(false);
  const onShownSideChangeRef = useRef<(() => void) | null>(null);
  const sideSeqRef = useRef(0);
  const loadSide = useCallback(() => {
    sideLoadedRef.current = true;
    sideDirtyRef.current = false;
    const seq = ++sideSeqRef.current;
    void Promise.allSettled([
      window.nestor.tracker.run("list_views", {}),
      window.nestor.tracker.run("list_tags", {}),
      window.nestor.tracker.run("list_applications", { due: true, limit: 1 }),
      window.nestor.tracker.run("list_applications", {
        activity: "unconfirmed",
        limit: 1,
      }),
      window.nestor.tracker.run("list_applications", {
        activity: "recent_replies",
        limit: 1,
      }),
      window.nestor.tracker.run("list_applications", {
        quietForDays: QUIET_DAYS,
        limit: 1,
      }),
    ]).then(([
      viewsResult,
      tagsResult,
      dueResult,
      unconfirmedResult,
      repliesResult,
      quietResult,
    ]) => {
      if (seq !== sideSeqRef.current) return;
      if (viewsResult.status === "fulfilled") {
        const nextViews = viewsResult.value.views;
        setViews((prev) =>
          prev.length === nextViews.length &&
          (prev.length === 0 ||
            JSON.stringify(prev) === JSON.stringify(nextViews))
            ? prev
            : nextViews,
        );
      }
      if (tagsResult.status === "fulfilled") {
        const nextTags = tagsResult.value.tags;
        setTags((prev) =>
          prev.length === nextTags.length &&
          prev.every(
            (item, index) =>
              item.tag === nextTags[index]?.tag &&
              item.count === nextTags[index]?.count,
          )
            ? prev
            : nextTags,
        );
      }
      if (dueResult.status === "fulfilled") {
        setDueCount(dueResult.value.total);
      }
      if (
        unconfirmedResult.status === "fulfilled" &&
        repliesResult.status === "fulfilled" &&
        quietResult.status === "fulfilled"
      ) {
        const next = {
          unconfirmed: unconfirmedResult.value.total,
          recentReplies: repliesResult.value.total,
          quiet: quietResult.value.total,
        };
        setActivityCounts((prev) =>
          prev &&
          prev.unconfirmed === next.unconfirmed &&
          prev.recentReplies === next.recentReplies &&
          prev.quiet === next.quiet
            ? prev
            : next,
        );
      }
    });
  }, []);
  useEffect(() => {
    return window.nestor.jobs.onChange((change) => {
      // Apply's queue and sends move the counts and follow-ups too.
      if (change.cause !== "tracker" && change.cause !== "application") return;
      if (onShownSideChangeRef.current) onShownSideChangeRef.current();
      else sideDirtyRef.current = true;
    });
  }, []);
  // Wait for the primary list read before starting secondary chrome queries
  // (saved views, tags, due count) so the cold visit prioritizes list + detail
  // IPCs and finishes in a single batched side-data commit.
  const primarySettled = !list.loading;
  useEffectWhileKeptRouteShown(() => {
    onShownSideChangeRef.current = loadSide;
    if (primarySettled && (!sideLoadedRef.current || sideDirtyRef.current))
      loadSide();
    return () => {
      onShownSideChangeRef.current = null;
    };
  }, [loadSide, primarySettled]);

  // `?jobId=` opens that application, for links from Home, Needs you, Schedule and the Assistant.
  const hasAssistantView = Boolean(searchParams.get("applications"));
  useEffect(() => {
    if (!hasLinkedJob) return;
    setActiveId(linked);
    setSheetOpen(true);
    listSheet.openIfStacked();
    if (hasAssistantView) return;
    let cancelled = false;
    void window.nestor.tracker
      .run("get_application", { jobId: linked })
      .then((target) => {
        if (cancelled || !target) return;
        const current = latest.current.query;
        const inLoadedList = latest.current.list.rows.some(
          (row) => row.id === linked,
        );
        if (target.row.archivedAt !== null) {
          const next: FilterState = { ...NO_FILTER, archived: true };
          if (!matchesAssistantListView(current, next)) {
            linkedFilter.current = next;
            setFilter(next);
          }
          setPrefs((p) => (p.layout === "board" ? { ...p, layout: "list" } : p));
          return;
        }
        const isNarrowed =
          current.archived ||
          current.statuses.length > 0 ||
          Boolean(current.text.trim()) ||
          current.tag !== null ||
          current.company !== null ||
          current.due ||
          current.activity !== null ||
          current.quietForDays !== null;
        if (isNarrowed && !inLoadedList) {
          linkedFilter.current = NO_FILTER;
          setFilter(NO_FILTER);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [hasLinkedJob, hasAssistantView, linked, navigationKey, listSheet.openIfStacked]);

  // Commit the first rows with their active application so the cold visit
  // never paints an intermediate "Pick an application" frame or delays
  // `get_application` until a passive effect after mount.
  if (
    activeId === null &&
    !hasLinkedJob &&
    !list.loading &&
    !list.error &&
    list.filter === query &&
    list.rows[0]
  ) {
    setActiveId(list.rows[0].id);
  }

  // A link can open a job thousands of rows beyond the first page. Keep
  // that explicit target when its accompanying view finishes loading.
  const linkedFilter = useRef<FilterState | null>(null);
  useEffect(() => setSelection(clearSelected), [query]);
  const previousFilter = useRef(query);
  useEffect(() => {
    if (list.loading || list.error || list.filter !== query) return;
    const changedFilter =
      previousFilter.current !== query &&
      linkedFilter.current !== query &&
      !matchesAssistantListView(previousFilter.current, {
        ...query,
        sort: previousFilter.current.sort,
      });
    if (
      activeId === null ||
      (changedFilter && !list.rows.some((row) => row.id === activeId))
    ) {
      setActiveId(list.rows[0]?.id ?? null);
      if (changedFilter) setSheetOpen(false);
    }
    previousFilter.current = query;
  }, [activeId, list.loading, list.error, list.filter, list.rows, query]);

  useAssistantTrackerView(searchParams.get("applications"), {
    requestId: navigationKey,
    current: { ...query, ...prefs },
    setSelection,
    applyView(view) {
      const next = {
        statuses: view.statuses ?? query.statuses,
        tag: view.tag === undefined ? query.tag : view.tag,
        company: view.company === undefined ? query.company : view.company,
        text: view.text ?? query.text,
        due: view.due ?? query.due,
        activity: view.activity ?? null,
        quietForDays:
          view.quietForDays === undefined
            ? query.quietForDays
            : view.quietForDays,
        archived: view.archived ?? query.archived,
        sort: view.sort ?? query.sort,
      };
      if (!matchesAssistantListView(query, next)) {
        if (Number.isInteger(linked) && linked > 0) linkedFilter.current = next;
        setFilter(next);
      }
      setPrefs((current) => {
        const nextLayout = view.archived
          ? "list"
          : (view.layout ?? current.layout);
        return {
          layout: nextLayout,
          density: view.density ?? current.density,
          columns: view.columns ?? current.columns,
        };
      });
    },
  });

  const latest = useRef({ selection, activeId, query, list });
  latest.current = { selection, activeId, query, list };
  useAssistantContextSource("applications", () => {
    const { selection, activeId, query, list } = latest.current;
    const active = list.rows.find((row) => row.id === activeId);
    return {
      screen: "applications",
      focus:
        activeId === null
          ? null
          : {
              kind: "application",
              id: String(activeId),
              label: active ? `${active.title} at ${active.company}` : null,
            },
      list: {
        listKind: "applications",
        selectedIds: list.rows
          .filter((row) => isSelected(selection, row.id))
          .map((row) => String(row.id)),
        displayedIds: list.rows.map((row) => String(row.id)),
        filteredIds: [],
        totalFilteredCount: list.total,
        filterSummary: JSON.stringify({
          ...query,
          allSelected: selection.all,
          except: selection.all ? [...selection.ids] : [],
        }),
        campaignId: null,
      },
    };
  });

  /** The ticked applications on screen, or the open one. */
  const target = useCallback((): TrackerSelectionInput | null => {
    const { selection, activeId, query } = latest.current;
    if (selection.all) {
      const filter = {
        statuses: query.statuses,
        tag: query.tag,
        company: query.company,
        text: query.text,
        due: query.due,
        activity: query.activity,
        quietForDays: query.quietForDays,
        archived: query.archived,
      };
      return { filter, except: [...selection.ids] };
    }
    if (selection.ids.size) return { ids: [...selection.ids] };
    return activeId === null ? null : { ids: [activeId] };
  }, []);

  const toggle = useCallback(
    (id: number, shiftKey: boolean) =>
      setSelection((current) =>
        toggleSelection(current, id, shiftKey, latest.current.list.rows),
      ),
    [],
  );

  const listKeys: ListKeys = {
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
    loadMore: () => void list.loadMore(),
    filterSelector: `#${FILTER_ID}`,
  };

  const exportCsv = async () => {
    try {
      const result = await window.nestor.tracker.exportCsv(query);
      showToast(
        result.outputPath
          ? savedFileToast(
              `Exported ${plural(result.rows, "application")}`,
              result.outputPath,
              showToast,
            )
          : { title: "Export cancelled. Nothing was saved." },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };

  const saveView = async (name: string) => {
    const { sort, ...filter } = query;
    try {
      const result = await window.nestor.tracker.run("save_view", {
        name,
        filter,
        sort,
      });
      showChange(`Saved the view ${name}`, result);
      setNaming(null);
      loadSide();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };

  const applyView = (view: TrackerView) => {
    if (view.filter.archived && prefs.layout === "board") {
      setPrefs((current) => ({ ...current, layout: "list" }));
    }
    setFilter({ ...view.filter, sort: view.sort });
  };

  const counts = list.counts;
  // A stage chip keeps the search, the company and the tag, so its number is
  // counted within them: it opens exactly the rows it counted.
  const stageCounts = list.matchingCounts ?? counts;
  // Every application once: the tracker's statuses (Applying counts only
  // those in flight) plus the ones Apply could not finish.
  const total = trackerFilterStatusValues.reduce(
    (sum, s) => sum + (counts[s] ?? 0),
    0,
  );
  // Sent applications, by hiring stage: every status that is not a lane's.
  const sentTrackedCount = trackerStatusValues.reduce(
    (sum, status) =>
      status === "applying" || status === "not_sent"
        ? sum
        : sum + (counts[status] ?? 0),
    0,
  );
  const hasSentApplications = sentTrackedCount > 0 || archivedCount > 0;
  const replyCheck = useReplyCheck(hasSentApplications);
  const [replyTracking, setReplyTracking] = useState<"settings" | TrackerReplySource | null>(null);
  // Returning from a role should keep the same history, even after its last Undo.
  const [replyScope, setReplyScope] = useState<ChangeScope>("all");
  const reviewChanges = (source: TrackerReplySource) => {
    setReplyScope(source);
    setReplyTracking(source);
  };
  const boardNotice = useBoardCheckNoticeRow(hasSentApplications, () =>
    reviewChanges("board"),
  );
  const replyNotices = useReplyCheckNoticeRows({
    ambiguous: replyCheck.ambiguous,
    onDismiss: replyCheck.dismissNotice,
    onReview: () => reviewChanges("mailbox"),
    onRetry: () => void replyCheck.checkReplies(),
    state: replyCheck.state,
  });
  const reviewReplies = searchParams.get("review") === "replies";
  useEffectWhileKeptRouteShown(() => {
    if (reviewReplies) {
      setReplyScope("mailbox");
      setReplyTracking("mailbox");
    }
  }, [reviewReplies, navigationKey]);
  const firstStep = useFirstApplicationStep(list.countsKnown && total === 0);
  const showColumns = prefs.columns;
  const singleView = views.length === 1 ? (views[0] ?? null) : null;
  // Every stage in pipeline order, each one chip in one place: Applying
  // through Awaiting reply, then Heard back, Assessment, Interview, Offer and
  // Closed. The row wraps on a narrow window instead of folding the hiring
  // stages into a menu.
  const visibleGroups = shownGroups(stageCounts);
  const showQuickNoReply =
    filter.quietForDays !== null && !filter.archived && !selecting;
  const showBulkArchive =
    !filter.archived &&
    (groupId === "not_sent" ||
      groupId === "closed" ||
      filter.statuses.length === 0);
  const showBulkMarkNoReply =
    !filter.archived &&
    (filter.quietForDays !== null || groupId === "applied");
  // Apply-owned rows cannot move. An all-pages selection can also include
  // hiring stages beyond the currently loaded rows.
  const showBulkMove =
    !filter.archived &&
    selectedCount > 0 &&
    (selection.all && list.nextCursor !== null
      ? !["applying", "ready", "needs_you", "not_sent"].includes(groupId ?? "")
      : list.rows.some(
          (row) =>
            isSelected(selection, row.id) &&
            row.status !== "applying" &&
            row.status !== "not_sent",
        ));

  const handleActivate = useCallback(
    (id: number) => {
      setActiveId(id);
      listSheet.openIfStacked();
    },
    [listSheet.openIfStacked],
  );
  const handleListRetry = useCallback(() => {
    void latest.current.list.refresh();
  }, []);
  const handleListLoadMore = useCallback(() => {
    void latest.current.list.loadMore();
  }, []);
  const handleQuickMarkNoReply = useCallback(
    (jobId: number) => {
      setMoving(true);
      void setStatus({ ids: [jobId] }, "no_reply").finally(() =>
        setMoving(false),
      );
    },
    [setStatus],
  );
  const renderSkeletonRow = useCallback(
    (index: number) => (
      <ApplicationRowSkeleton
        columns={showColumns}
        density={prefs.density}
        index={index}
      />
    ),
    [prefs.density, showColumns],
  );
  const renderRow = useCallback(
    (row: TrackerRow, state: ListRowState) => (
      <ApplicationRow
        {...state}
        columns={showColumns}
        density={prefs.density}
        onActivate={handleActivate}
        onQuickMarkNoReply={
          showQuickNoReply && row.status === "applied"
            ? handleQuickMarkNoReply
            : undefined
        }
        onToggle={toggle}
        quickActionBusy={moving}
        row={row}
      />
    ),
    [
      handleActivate,
      handleQuickMarkNoReply,
      moving,
      prefs.density,
      showColumns,
      showQuickNoReply,
      toggle,
    ],
  );

  // Compact min-w + short "Filter…" placeholder keeps all 5 controls on a
  // single row without mid-glyph placeholder clipping at 1050×760 or 1280×720.
  const searchInput = (
    <Input
      aria-label="Find an application"
      className="min-w-20 flex-1"
      data-list-search
      id={FILTER_ID}
      onChange={(event) =>
        setFilter((f) => ({ ...f, text: event.target.value }))
      }
      placeholder="Filter…"
      size="toolbar"
      title="Filter by company or role"
      type="search"
      value={filter.text}
    />
  );
  // Unconfirmed ends the stage row while the row has room for it. When it has
  // not, it moves into the Filters menu beside Recent replies, the other
  // filter that narrows by activity rather than stage. Room is measured, not
  // assumed from the window width: which stages show depends on which hold
  // applications, so a fixed width hid the chip from a row with space to spare.
  const unconfirmedRoom = useRowEndRoom(activityCounts?.unconfirmed ?? "");
  const unconfirmedInMenu = !unconfirmedRoom.fits && prefs.layout !== "board";
  // Saved views can select a single Closed outcome or span several stages.
  const rejectedOnly = !filter.archived && filter.statuses.length === 1 && filter.statuses[0] === "rejected";
  const customStages =
    !filter.archived && !groupId && filter.statuses.length > 0
      ? filter.statuses.length > 1
        ? plural(filter.statuses.length, "stage")
        : TRACKER_STATUS_LABEL[filter.statuses[0] as TrackerStatus]
      : null;
  const quickView = (next: Partial<FilterState>) => {
    setFilter({ ...NO_FILTER, ...next });
  };
  const stageDivider = (
    <span
      aria-hidden="true"
      className="mx-1.5 hidden h-3.5 w-px shrink-0 bg-(--surface-panel-border) @min-[44rem]/filters:inline-block"
    />
  );
  const unconfirmedChip = (
    <FilterChip label="Unconfirmed" active={filter.activity === "unconfirmed"}
      count={activityCounts?.unconfirmed ?? 0}
      countKnown={activityCounts !== null}
      title="Subset of Waiting — sends Apply couldn't confirm went through. Checking never resends."
      toolbar={prefs.layout === "board"}
      onClick={() => quickView({ activity: "unconfirmed" })} />
  );
  // Secondary quick filters and modifiers live behind one Filters menu, so
  // the pipeline stages keep a single row and the list keeps its height at
  // 1280×720 with both notices showing. Every filter stays one click away.
  const secondaryActiveCount = [
    filter.due,
    rejectedOnly,
    filter.activity === "recent_replies",
    unconfirmedInMenu && filter.activity === "unconfirmed",
    filter.quietForDays !== null,
    filter.archived,
    Boolean(filter.tag),
    Boolean(filter.company),
  ].filter(Boolean).length;

  // The Filters menu and Save view sit in the list's own tool row beside
  // search, sort and columns, so the stage chips above keep a single row at
  // 1280×720 instead of spilling these two onto a mostly-empty second row.
  // The board has no list bar: there they end its one filter row.
  const filterTools = (
    <>
      <ApplicationFiltersMenu
        activeCount={secondaryActiveCount}
        toolbar
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1" role="group" aria-label="More filters">
        {unconfirmedInMenu ? unconfirmedChip : null}
        <FilterChip label="Needs follow-up" active={filter.due}
          count={dueCount} countKnown={list.countsKnown}
          onClick={() => quickView({ due: true, sort: "next" })} />
        <FilterChip label="Recent replies" active={filter.activity === "recent_replies"}
          count={activityCounts?.recentReplies ?? 0}
          countKnown={activityCounts !== null}
          title="Applications with replies in the last 7 days"
          onClick={() => quickView({ activity: "recent_replies" })} />
        <FilterChip label="Rejected" active={rejectedOnly}
          count={counts.rejected} countKnown={list.countsKnown}
          stageCount="rejected"
          onClick={() => quickView({ statuses: ["rejected"] })} />
        <FilterChip
          active={filter.quietForDays !== null}
          // The count is for the default window; a saved view's own window
          // shows its count in the list summary instead.
          {...(filter.quietForDays === null || filter.quietForDays === QUIET_DAYS
            ? {
                count: activityCounts?.quiet ?? 0,
                countKnown: activityCounts !== null,
              }
            : {})}
          label={`Quiet ${filter.quietForDays ?? QUIET_DAYS}+ days`}
          // Like the other quick filters, turning it on opens the list its
          // count is of: every application, whatever was being searched.
          onClick={() =>
            filter.quietForDays === null
              ? quickView({ quietForDays: QUIET_DAYS })
              : setFilter((f) => ({ ...f, quietForDays: null }))
          }
        />
        {archivedCount > 0 || filter.archived ? (
          <FilterChip
            active={filter.archived}
            count={archivedCount}
            countKnown={list.countsKnown}
            label="Archived"
            title={`${archivedCount.toLocaleString()} archived applications (kept separate from the ${total.toLocaleString()} active ones — receipts, answers and timeline stay saved).`}
            onClick={() => {
              if (!filter.archived && prefs.layout === "board") {
                setPrefs((p) => ({ ...p, layout: "list" }));
              }
              setFilter((f) => ({
                ...f,
                archived: !f.archived,
                activity: null,
                due: false,
                statuses: !f.archived ? [] : f.statuses,
                quietForDays: !f.archived ? null : f.quietForDays,
              }));
            }}
          />
        ) : null}
        {tags.length > 0 ? (
          <select
            aria-label="Tag"
            className="h-8 max-w-52 shrink-0 rounded-(--radius-field) border border-(--field-border) bg-card px-2.5 text-(length:--text-small) outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
            onChange={(event) =>
              setFilter((f) => ({ ...f, tag: event.target.value || null }))
            }
            value={filter.tag ?? ""}
          >
            <option value="">Any tag</option>
            {tags.map(({ tag, count }) => (
              <option key={tag} value={tag}>
                {tag} ({count})
              </option>
            ))}
          </select>
        ) : null}
        {singleView ? (
          <Button
            aria-label={`Open view ${singleView.name}`}
            className="max-w-56 min-w-0 shrink"
            onClick={() => applyView(singleView)}
            size="toolbar"
            title={singleView.name}
            variant="outline"
          >
            <span className="truncate">{singleView.name}</span>
          </Button>
        ) : views.length > 1 ? (
          <select
            aria-label="Saved views"
            className="h-8 max-w-52 shrink-0 rounded-(--radius-field) border border-(--field-border) bg-card px-2.5 text-(length:--text-small) outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
            onChange={(event) => {
              const view = views.find((v) => String(v.id) === event.target.value);
              if (view) applyView(view);
            }}
            value=""
          >
            <option value="">Saved views…</option>
            {views.map((view) => (
              <option key={view.id} value={view.id}>
                {view.name}
              </option>
            ))}
          </select>
        ) : null}
        </div>
      </ApplicationFiltersMenu>
      {naming === null ? (
        <Button
          aria-label="Save view"
          className="ml-auto shrink-0"
          data-save-view
          onClick={() => setNaming("")}
          size="toolbar"
          title="Save these filters as a view"
          variant="ghost"
        >
          <Save aria-hidden />
          {/* A narrow list bar keeps the icon (named by its label). */}
          <span
            className={
              prefs.layout === "board"
                ? undefined
                : "hidden @[34rem]/apptools:inline"
            }
          >
            Save view
          </span>
        </Button>
      ) : (
        <form
          className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (naming.trim()) void saveView(naming.trim());
          }}
        >
          <Input
            aria-label="Name this view"
            autoFocus
            className="w-40"
            onChange={(event) => setNaming(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setNaming(null);
            }}
            placeholder="Name this view"
            size="toolbar"
            value={naming}
          />
          <Button disabled={!naming.trim()} size="toolbar" type="submit">
            Save
          </Button>
          <Button
            onClick={() => setNaming(null)}
            size="toolbar"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        </form>
      )}
    </>
  );
  const filters = (
    <div
      // One row: the pipeline in order, All then every stage. In the list,
      // Filters and Save view live in the list's tool row; on the board they
      // end this row.
      className={cn(
        "@container/filters flex min-w-0 flex-wrap items-center",
        prefs.layout === "board" ? "gap-2" : "gap-1",
      )}
      data-application-filters
    >
      <div className="contents" role="group" aria-label="Quick filters">
        <FilterChip
          label="All"
          stageCount="all"
          title={
            archivedCount > 0
              ? `${total.toLocaleString()} in this view · ${archivedCount.toLocaleString()} archived`
              : "Show applications across all stages and clear filters."
          }
          toolbar={prefs.layout === "board"}
          active={!filter.archived && !filter.statuses.length && !filter.activity && !filter.due && !filter.quietForDays && !filter.tag && !filter.company && !filter.text}
          count={total}
          countKnown={list.countsKnown}
          onClick={() => setFilter(NO_FILTER)}
        />
      </div>
      {prefs.layout === "board" ? (
        <div className="min-w-40">{searchInput}</div>
      ) : null}
      {prefs.layout === "board" ? (
        <select
          aria-label="Stage"
          // On the board the columns are the stages, so the stage filter is
          // this one compact menu at every width, never a second row of the
          // same stages as chips above the columns. The list shows every stage
          // as a chip instead.
          className="h-8 shrink-0 rounded-(--radius-field) border border-(--field-border) bg-card px-2.5 text-(length:--text-small) outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
          onChange={(event) => {
            const group = STAGE_GROUPS.find((g) => g.id === event.target.value);
            setFilter((f) => ({
              ...f,
              archived: false,
              activity: null,
              due: false,
              quietForDays: null,
              statuses: group ? [...group.statuses] : [],
            }));
          }}
          value={
            filter.archived ? "" : (groupId ?? (customStages ? "custom" : ""))
          }
        >
          <option value="">All stages</option>
          {customStages ? (
            <option disabled value="custom">
              {customStages}
            </option>
          ) : null}
          {visibleGroups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.label} (
              {countText(countGroup(stageCounts, group.statuses), list.countsKnown)})
            </option>
          ))}
        </select>
      ) : null}
      {prefs.layout !== "board" ? (
        <div
          aria-label="Which applications"
          className="contents"
          role="group"
        >
          {customStages && !rejectedOnly ? (
            <FilterChip
              active
              label={customStages}
              title="Clear the selected stage filters."
              onClick={() => setFilter((f) => ({ ...f, statuses: [] }))}
            />
          ) : null}
          {visibleGroups
            .filter((group) => {
              const groupCount = countGroup(stageCounts, group.statuses);
              return (
                !list.countsKnown ||
                group.id === "applied" ||
                groupCount > 0 ||
                groupId === group.id
              );
            })
            .map((group, index) => (
              <span key={group.id} className="inline-flex shrink-0 items-center gap-1">
                {/* Awaiting reply always starts the sent stages. Only a visible
                    pre-send chip can precede it in this filtered list. */}
                {group.id === "applied" && index > 0 ? stageDivider : null}
                <FilterChip
                  active={!filter.archived && groupId === group.id}
                  count={countGroup(stageCounts, group.statuses)}
                  countKnown={list.countsKnown}
                  label={group.label}
                  stageCount={group.id}
                  title={group.hint}
                  onClick={() =>
                    setFilter((f) => {
                      const leaving = !f.archived && groupId === group.id;
                      return {
                        ...f,
                        archived: false,
                        activity: null,
                        due: false,
                        quietForDays: null,
                        statuses: leaving ? [] : [...group.statuses],
                        // Interviews read best soonest first.
                        ...(group.id === "interview" && !leaving
                          ? { sort: "next" as const }
                          : {}),
                      };
                    })
                  }
                />
              </span>
            ))}
          {/* Unconfirmed is a subset of Waiting, separate from additive
              stages. Without room here it lives in the Filters menu. */}
          <span
            // Whatever the last line of the row has left over. The negative
            // margin cancels the row gap, so this never starts its own line.
            className="-ml-1 flex h-6 min-w-0 flex-1 items-center overflow-x-clip"
            data-unconfirmed-slot
            ref={unconfirmedRoom.slotRef}
          >
            {unconfirmedInMenu ? null : (
              <span
                className="inline-flex shrink-0 items-center gap-1 pl-1"
                ref={unconfirmedRoom.itemRef}
              >
                {stageDivider}
                {unconfirmedChip}
              </span>
            )}
          </span>
        </div>
      ) : (
        unconfirmedChip
      )}
      {prefs.layout === "board" ? filterTools : null}
    </div>
  );

  const handleFilterCompany = useCallback((company: string) => {
    const trimmed = company.trim();
    if (!trimmed) return;
    setFilter((f) => ({ ...f, company: trimmed }));
  }, []);
  const detail = (
    <ApplicationDetail
      framed={false}
      id="applications-board-detail"
      jobId={activeId}
      onFilterCompany={(company) => {
        handleFilterCompany(company);
        setSheetOpen(false);
      }}
      rows={list.rows}
    />
  );
  const emptyApplications = (
    <ListEmpty
      action={{
        label: firstStep.label,
        onClick: () => void navigate(firstStep.to),
      }}
      detail={firstStep.detail}
      title="No applications yet"
    />
  );
  const listDetail = (
    <ApplicationDetail
      firstRead={!list.countsKnown && list.loading}
      jobId={activeId}
      list={besideList(list)}
      onBack={listSheet.close}
      onFilterCompany={handleFilterCompany}
      rows={list.rows}
    />
  );

  return (
    <LockedScreenLayout
      contentClassName={
        prefs.layout === "board"
          ? "split:overflow-hidden"
          : "flex flex-col overflow-hidden"
      }
      lockContentHeight
      lockStacked={prefs.layout !== "board"}
      // The board's columns get 8px clear of the toolbar; the list keeps its height.
      topClassName={prefs.layout === "board" ? "pb-2" : "pb-1.5"}
      topContent={
        <div className="flex min-w-0 flex-col gap-1" ref={headerRef}>
          {prefs.layout === "list" ? <ListShortcuts {...listKeys} /> : null}
          <PageHeader
            actions={
              <>
                {dueCount > 0 && !filter.due ? (
                  <Button
                    className="max-w-52"
                    onClick={() =>
                      setFilter({ ...NO_FILTER, due: true, sort: "next" })
                    }
                    size="toolbar"
                    title={`Follow up on ${plural(dueCount, "application")}`}
                    // With an application open, its own action leads.
                    variant={activeId === null ? "primary" : "outline"}
                  >
                    <span className="truncate">
                      Follow up on {plural(dueCount, "application")}
                    </span>
                  </Button>
                ) : null}
                <div className="inline-flex items-center">
                {hasSentApplications ? (
                  <HintTip content="Check mailbox for employer replies">
                    <Button
                      className="rounded-r-none"
                      aria-busy={replyCheck.isRunning || undefined}
                      data-check-replies
                      disabled={replyCheck.isRunning}
                      onClick={() => void replyCheck.checkReplies()}
                      size="toolbar"
                      variant="outline"
                    >
                      {replyCheck.isRunning ? (
                        <Loader2 aria-hidden className="animate-spin" />
                      ) : (
                        <MailCheck aria-hidden />
                      )}
                      {replyCheck.isRunning ? "Checking replies…" : "Check replies"}
                    </Button>
                  </HintTip>
                ) : null}
                <ReplyTracking
                  adjacent={hasSentApplications}
                  possibleMatches={replyCheck.state.possibleMatches}
                  mailboxAvailability={replyCheck.state.availability}
                  mailboxStatus={replyCheck.state.status}
                  updates={replyCheck.state.changesToReview?.count ?? 0}
                  open={replyTracking !== null}
                  scope={replyScope}
                  onScopeChange={setReplyScope}
                  reviewSource={replyTracking === "board" || replyTracking === "mailbox" ? replyTracking : undefined}
                  onOpenChange={(open) => setReplyTracking(open ? "settings" : null)}
                  onView={(jobId) => {
                    setReplyTracking(null);
                    setSelection(NO_SELECTION);
                    if (prefs.layout === "board") {
                      setActiveId(jobId);
                      setSheetOpen(true);
                    } else {
                      handleActivate(jobId);
                    }
                  }}
                />
                </div>
                <Button
                  onClick={() => void exportCsv()}
                  size="toolbar"
                  title="Export CSV"
                  variant="outline"
                >
                  <Download aria-hidden />
                  {/* Labeled at every width, like its neighbours. */}
                  Export
                </Button>
                {prefs.layout === "board" ? (
                  // Bulk work across stages happens in the list: Select on
                  // the board opens the list in select mode, filters kept.
                  <Button
                    onClick={() => {
                      setPrefs((p) => ({ ...p, layout: "list" }));
                      setSelection(SELECTING);
                    }}
                    size="toolbar"
                    title="Select applications to move several at once (opens the list)"
                    variant="ghost"
                  >
                    <ListChecks aria-hidden />
                    <span className="sr-only xl:not-sr-only">Select</span>
                  </Button>
                ) : null}
                <SegmentedControl<Layout>
                  label="Show as"
                  onValueChange={(layout) => {
                    if (layout === "board" && filter.archived) {
                      setFilter((f) => ({ ...f, archived: false }));
                    }
                    setPrefs((p) => ({ ...p, layout }));
                  }}
                  options={[
                    { value: "list", label: "List" },
                    { value: "board", label: "Board" },
                  ]}
                  value={prefs.layout}
                />
              </>
            }
            description="Every application, where it stands and what is next."
            title="Applications"
          />
          {/* One status bar for every notice (C3); the rest fold behind +N more. */}
          <NoticeStack
            animate
            rows={[
              ...(boardNotice ? [boardNotice] : []),
              ...(replyCheck.showNotice ? replyNotices : []),
            ]}
          />
          {filters}
        </div>
      }
    >
      {prefs.layout === "board" ? (
        // The board takes the whole width; a card's details open over it.
        <div
          className="relative flex min-h-0 flex-1 split:h-full"
          data-application-list-state={JSON.stringify({
            ...query,
            layout: prefs.layout,
            selectedIds: [...selection.ids],
            all: selection.all,
          })}
        >
          <ApplicationsBoard
            activeId={sheetOpen ? activeId : null}
            counts={counts}
            empty={
              list.error ? (
                <ListReadError
                  error={list.error}
                  onRetry={() => void list.refresh()}
                  what="Applications"
                />
              ) : list.countsKnown ? (
                emptyApplications
              ) : (
                <span role="status">Loading applications…</span>
              )
            }
            filter={query}
            onActivate={(id) => {
              setActiveId(id);
              setSheetOpen(true);
            }}
            sheetOpen={sheetOpen && activeId !== null}
          />
          {sheetOpen && activeId !== null ? null : <BoardOverflowCue />}
          {sheetOpen && activeId !== null ? (
            <BoardDetailSheet onClose={() => setSheetOpen(false)}>
              {detail}
            </BoardDetailSheet>
          ) : null}
        </div>
      ) : (
        <ListDetailLayout
          applicationState={{
            ...query,
            ...prefs,
            selectedIds: [...selection.ids],
            all: selection.all,
          }}
          detailId="applications-list-detail"
          detail={listDetail}
          sheet={{
            open: listSheet.open && activeId !== null,
            onClose: listSheet.close,
          }}
          table
          list={
            <ListPane<TrackerRow>
              activeId={activeId}
              bulkActions={
                <>
                  {filter.archived ? (
                    <Button
                      data-bulk-restore
                      disabled={moving}
                      onClick={() => {
                        const sel = target();
                        if (!sel) return;
                        setMoving(true);
                        void setArchived(sel, false)
                          .then(() => setSelection(NO_SELECTION))
                          .finally(() => setMoving(false));
                      }}
                      size="toolbar"
                      type="button"
                      variant="outline"
                    >
                      <ArchiveRestore aria-hidden />
                      Restore
                    </Button>
                  ) : null}
                  {showBulkMarkNoReply ? (
                    <Button
                      data-bulk-mark-no-reply
                      disabled={moving}
                      onClick={() => {
                        const sel = target();
                        if (!sel) return;
                        setMoving(true);
                        void setStatus(sel, "no_reply")
                          .then(() => setSelection(NO_SELECTION))
                          .finally(() => setMoving(false));
                      }}
                      size="toolbar"
                      title="Close selected applications as No reply (receipts kept)"
                      type="button"
                      variant="outline"
                    >
                      Mark no reply
                    </Button>
                  ) : null}
                  {showBulkArchive ? (
                    <Button
                      data-bulk-archive
                      disabled={moving}
                      onClick={() => {
                        const sel = target();
                        if (!sel) return;
                        setMoving(true);
                        void setArchived(sel, true)
                          .then(() => setSelection(NO_SELECTION))
                          .finally(() => setMoving(false));
                      }}
                      size="toolbar"
                      title="Archive inactive or closed applications (receipts and history are preserved)"
                      type="button"
                      variant="outline"
                    >
                      <Archive aria-hidden />
                      Archive
                    </Button>
                  ) : null}
                  {showBulkMove ? (
                    <select
                      aria-busy={moving || undefined}
                      aria-label={`Move ${plural(selectedCount, "selected application")} to`}
                      className="h-8 rounded-(--radius-button) border border-(--control-border) bg-card px-2 text-(length:--text-small) font-medium outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow) disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={moving}
                      onChange={(event) => {
                        const status = event.target.value as Exclude<
                          TrackerStatus,
                          "applying" | "not_sent"
                        >;
                        if (!status) return;
                        const selection = target();
                        if (!selection) return;
                        setMoving(true);
                        void setStatus(selection, status)
                          .then(() => setSelection(NO_SELECTION))
                          .finally(() => setMoving(false));
                      }}
                      value=""
                    >
                      <option value="">Move to…</option>
                      {[
                        ...OPEN_STATUSES,
                        "rejected",
                        "withdrawn",
                        "no_reply",
                      ].map((status) => (
                        <option key={status} value={status}>
                          {TRACKER_STATUS_LABEL[status as TrackerStatus]}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </>
              }
              notice={
                filter.company ||
                (groupId === "not_sent" &&
                  !filter.archived &&
                  !selecting &&
                  list.total > 0) ||
                (filter.quietForDays !== null &&
                  !filter.archived &&
                  !selecting &&
                  list.total > 0) ? (
                  <div className="grid min-w-0 gap-2">
                    {filter.company ? (
                      <div
                        className="flex min-w-0 items-center justify-between gap-2 text-(length:--text-small) text-foreground-soft"
                        data-company-filter-bar
                      >
                        <span className="min-w-0 truncate">
                          Employer:{" "}
                          <strong className="font-medium text-foreground">
                            {filter.company}
                          </strong>
                        </span>
                        <Button
                          aria-label={`Clear employer filter ${filter.company}`}
                          onClick={() =>
                            setFilter((f) => ({ ...f, company: null }))
                          }
                          size="xs"
                          type="button"
                          variant="outline"
                        >
                          <X aria-hidden="true" />
                          All employers
                        </Button>
                      </div>
                    ) : null}
                    {groupId === "not_sent" &&
                    !filter.archived &&
                    !selecting &&
                    list.total > 0 ? (
                      <div
                        className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-(length:--text-small) text-foreground-soft"
                        data-not-sent-archive
                      >
                        <span className="min-w-0">
                          These weren’t sent. Archive them to clear the list;
                          receipts and history are kept.
                        </span>
                        <Button
                          disabled={moving}
                          onClick={() => {
                            setMoving(true);
                            void setArchived(
                              {
                                filter: {
                                  statuses: filter.statuses,
                                  tag: filter.tag,
                                  company: filter.company,
                                  text: filter.text,
                                  due: filter.due,
                                  activity: filter.activity,
                                  quietForDays: filter.quietForDays,
                                  archived: false,
                                },
                                except: [],
                              },
                              true,
                            ).finally(() => setMoving(false));
                          }}
                          size="toolbar"
                          title="Archive every Not sent application shown (receipts and history are kept)"
                          variant="outline"
                        >
                          <Archive aria-hidden />
                          {list.totalCapped
                            ? "Archive all"
                            : `Archive all ${list.total.toLocaleString()}`}
                        </Button>
                      </div>
                    ) : null}
                    {filter.quietForDays !== null &&
                    !filter.archived &&
                    !selecting &&
                    list.total > 0 ? (
                      <div
                        className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-(length:--text-small) text-foreground-soft"
                        data-quiet-mark-no-reply
                      >
                        <span className="min-w-0">
                          No news for {filter.quietForDays}+ days. Follow up, or
                          close them all as No reply (Undo available).
                        </span>
                        <Button
                          disabled={moving}
                          onClick={() => {
                            setMoving(true);
                            void setStatus(
                              {
                                filter: {
                                  statuses: filter.statuses,
                                  tag: filter.tag,
                                  company: filter.company,
                                  text: filter.text,
                                  due: filter.due,
                                  activity: filter.activity,
                                  quietForDays: filter.quietForDays,
                                  archived: false,
                                },
                                except: [],
                              },
                              "no_reply",
                            ).finally(() => setMoving(false));
                          }}
                          size="toolbar"
                          title="Close every quiet application shown as No reply (receipts kept, Undo available)"
                          variant="outline"
                        >
                          {list.totalCapped
                            ? "Mark all as No reply"
                            : `Mark all ${list.total.toLocaleString()} as No reply`}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null
              }
              columnHeaders={
                <ApplicationColumnHeaders
                  columns={showColumns}
                  quickActionSpace={showQuickNoReply}
                />
              }
              endNote={
                filter.statuses.length > 0 ||
                filter.tag ||
                filter.company ||
                filter.activity ||
                filter.text.trim() ||
                filter.due ||
                filter.quietForDays !== null ||
                filter.archived
                  ? null
                  : "Applications appear here as Apply starts them."
              }
              empty={
                filter.archived ? (
                  <ListEmpty
                    action={{
                      label: "Show active applications",
                      onClick: () =>
                        setFilter((current) => ({
                          ...NO_FILTER,
                          sort: current.sort,
                        })),
                    }}
                    detail="Archived applications keep their receipts, answers, and timeline."
                    title="No archived applications"
                  />
                ) : total === 0 ? (
                  emptyApplications
                ) : (
                  <ListEmpty
                    action={{
                      label: "Clear filters",
                      onClick: () =>
                        setFilter((current) => ({
                          ...NO_FILTER,
                          sort: current.sort,
                        })),
                    }}
                    title="No application matches these filters."
                  />
                )
              }
              estimatedRowHeight={prefs.density === "compact" ? 53 : 65}
              fillStacked
              hasMore={list.nextCursor !== null}
              immediatePlaceholder={!list.countsKnown}
              label="Applications"
              loading={list.loading}
              error={list.error}
              onRetry={handleListRetry}
              noun="application"
              variableRowHeight
              windowed
              onLoadMore={handleListLoadMore}
              onSelectionChange={setSelection}
              renderSkeletonRow={renderSkeletonRow}
              renderRow={renderRow}
              rows={list.rows}
              selectedCount={selectedCount}
              selection={selection}
              summary={
                !filter.archived &&
                filter.statuses.length === 0 &&
                !filter.activity &&
                !filter.due &&
                filter.quietForDays === null &&
                !filter.tag &&
                !filter.company &&
                !filter.text.trim() &&
                list.countsKnown &&
                sentTrackedCount > 0 &&
                sentTrackedCount !== list.total ? (
                  <span className="tabular-nums">
                    {list.total.toLocaleString()}
                    {list.totalCapped ? "+" : ""}{" "}
                    {list.total === 1 ? "application" : "applications"} ·{" "}
                    {sentTrackedCount.toLocaleString()} sent
                  </span>
                ) : undefined
              }
              toolbar={
                <div
                  className={cn(
                    "@container/apptools flex min-w-0 flex-1 items-center gap-1.5",
                    naming === null ? "flex-nowrap" : "flex-wrap",
                  )}
                >
                  {searchInput}
                  <ViewOptions prefs={prefs} setPrefs={setPrefs} />
                  <select
                    aria-label="Sort"
                    className="h-8 shrink-0 rounded-(--radius-field) border border-(--control-border) bg-card px-2 text-(length:--text-small) outline-none focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow)"
                    onChange={(event) =>
                      setFilter((f) => ({
                        ...f,
                        sort: event.target.value as TrackerSort,
                      }))
                    }
                    value={filter.sort}
                  >
                    <option value="recent">Latest change</option>
                    <option value="applied">Newest applied</option>
                    <option value="next">Next up</option>
                  </select>
                  {filterTools}
                </div>
              }
              total={list.total}
              totalCapped={list.totalCapped}
            />
          }
        />
      )}
    </LockedScreenLayout>
  );
}

// The board has independent, paged columns. Its arrow keys must not
// change the open card or select rows in the hidden list.
function ListShortcuts(props: ListKeys) {
  useListKeys(props);
  return null;
}

function FilterChip(props: {
  label: string;
  title?: string;
  count?: number;
  /** False while the count is unread (a failed first read): "–", not 0. */
  countKnown?: boolean;
  active: boolean;
  onClick: () => void;
  /** Beside 32px toolbar fields, the chip takes the same tier (K2). */
  toolbar?: boolean;
  /** Pipeline stage this chip counts, exposed with `data-count` for checks. */
  stageCount?: string;
}) {
  return (
    <HintTip content={props.title}>
      <button
        aria-pressed={props.active}
        data-count={
          props.stageCount !== undefined && (props.countKnown ?? true)
            ? props.count
            : undefined
        }
        data-stage-count={props.stageCount}
        className={cn(
          props.toolbar ? FILTER_CHIP_CLASS : FILTER_CHIP_XS_CLASS,
          !props.toolbar && "@max-[62rem]/filters:gap-1 @max-[62rem]/filters:px-1.5",
          props.active && FILTER_CHIP_ACTIVE_CLASS,
        )}
        onClick={props.onClick}
        type="button"
      >
        {props.label}
        {props.count !== undefined ? (
          <CountFigure
            className="text-muted-foreground"
            count={props.count}
            known={props.countKnown ?? true}
            slot={`applications:${props.label}`}
          />
        ) : null}
      </button>
    </HintTip>
  );
}

/**
 * The secondary filters (follow-ups, replies, Rejected, Quiet, Archived, tags,
 * saved views) behind one compact button, so the pipeline stages keep one row
 * above the list. The button shows how many of them are on.
 */
function ApplicationFiltersMenu(props: {
  activeCount: number;
  children: ReactNode;
  toolbar?: boolean;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const open = placement !== null;

  useEffectWhileKeptRouteShown(() => () => setPlacement(null), []);

  useEffect(() => {
    if (!open) return undefined;
    const onDismiss = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setPlacement(null);
          buttonRef.current?.focus();
        }
        return;
      }
      const target = event.target as Node;
      if (
        !surfaceRef.current?.contains(target) &&
        !buttonRef.current?.contains(target)
      ) {
        setPlacement(null);
      }
    };
    window.addEventListener("mousedown", onDismiss);
    window.addEventListener("keydown", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onDismiss);
      window.removeEventListener("keydown", onDismiss);
    };
  }, [open]);

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          props.toolbar ? FILTER_CHIP_CLASS : FILTER_CHIP_XS_CLASS,
          props.activeCount > 0 && FILTER_CHIP_ACTIVE_CLASS,
        )}
        data-application-filters-menu
        onClick={() => {
          if (open) {
            setPlacement(null);
            return;
          }
          const rect = buttonRef.current?.getBoundingClientRect();
          if (!rect) return;
          const width = 320;
          setPlacement({
            top: rect.bottom + 6,
            left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
            width,
            maxHeight: Math.max(200, window.innerHeight - rect.bottom - 16),
          });
        }}
        ref={buttonRef}
        title="More filters: follow-ups, replies, Rejected, Quiet, Archived, tags and saved views"
        type="button"
      >
        Filters
        {props.activeCount > 0 ? (
          <span className="tabular-nums">· {props.activeCount}</span>
        ) : null}
        <ChevronDown aria-hidden className="size-3" />
      </button>
      <Popover
        className="grid gap-2 p-3"
        label="More filters"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surfaceRef}
      >
        {props.children}
      </Popover>
    </>
  );
}

/** Which columns the list shows and how tightly (portalled, away from Select). */
function ViewOptions(props: {
  prefs: Prefs;
  setPrefs: (update: (prefs: Prefs) => Prefs) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const open = placement !== null;

  useEffectWhileKeptRouteShown(() => () => setPlacement(null), []);

  useEffect(() => {
    if (!open) return undefined;
    const onDismiss = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setPlacement(null);
          buttonRef.current?.focus();
        }
        return;
      }
      const target = event.target as Node;
      if (
        !surfaceRef.current?.contains(target) &&
        !buttonRef.current?.contains(target)
      ) {
        setPlacement(null);
      }
    };
    window.addEventListener("mousedown", onDismiss);
    window.addEventListener("keydown", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onDismiss);
      window.removeEventListener("keydown", onDismiss);
    };
  }, [open]);

  return (
    <>
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          if (open) {
            setPlacement(null);
            return;
          }
          const rect = buttonRef.current?.getBoundingClientRect();
          if (!rect) return;
          const width = 208;
          // Anchor to the Columns button's right edge so it opens leftward over
          // the search input and never overlaps Select on the far right.
          const left = Math.max(
            8,
            Math.min(rect.right - width, window.innerWidth - width - 8),
          );
          setPlacement({
            top: rect.bottom + 6,
            left,
            width,
            maxHeight: Math.max(200, window.innerHeight - rect.bottom - 16),
          });
        }}
        ref={buttonRef}
        size="toolbar"
        type="button"
        variant="ghost"
      >
        <Columns3 aria-hidden />
        Columns
      </Button>
      <Popover
        className="grid gap-2 p-3"
        label="Columns and density"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surfaceRef}
      >
        {ALL_COLUMNS.map((column) => (
          <label className="flex items-center gap-2 text-sm" key={column}>
            <Checkbox
              checked={props.prefs.columns.includes(column)}
              onCheckedChange={(checked) =>
                props.setPrefs((prefs) => ({
                  ...prefs,
                  columns: checked
                    ? ALL_COLUMNS.filter(
                        (c) => c === column || prefs.columns.includes(c),
                      )
                    : prefs.columns.filter((c) => c !== column),
                }))
              }
            />
            {COLUMN_LABEL[column]}
          </label>
        ))}
        <SegmentedControl<Density>
          label="Density"
          onValueChange={(density) =>
            props.setPrefs((prefs) => ({ ...prefs, density }))
          }
          options={[
            { value: "compact", label: "Compact" },
            { value: "comfortable", label: "Roomy" },
          ]}
          value={props.prefs.density}
        />
      </Popover>
    </>
  );
}

/** Pinned column headers matching `ApplicationRow`'s grid and select padding. */
function ApplicationColumnHeaders(props: {
  columns: readonly Column[];
  quickActionSpace: boolean;
}) {
  const shows = (column: Column) => props.columns.includes(column);
  const stage = shows("status") || shows("since");
  const timing = shows("next") || shows("applied");
  const stageHeading =
    shows("status") && shows("since")
      ? "Status · Since"
      : shows("status")
        ? "Status"
        : "Since";
  const timingHeading =
    shows("next") && shows("applied")
      ? "Next · Applied"
      : shows("next")
        ? "Next"
        : "Applied";
  return (
    <div className="@container/approw min-w-0">
      <div
        className={cn(
          applicationRowGridClassName(stage, timing),
          LIST_ROW_SELECT_PAD_CLASS,
          props.quickActionSpace && "pr-32",
          "border-b-0 pl-4 py-1.5 text-xs font-medium text-foreground-muted",
        )}
      >
        <span className="truncate">
          {shows("tags") ? "Company · Role · Tags" : "Company · Role"}
        </span>
        {stage ? <span className="truncate">{stageHeading}</span> : null}
        {timing ? (
          <span
            className={cn(
              "truncate",
              stage ? "hidden @2xl/approw:block" : "block",
            )}
          >
            {timingHeading}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One application as a row of the columns the person chose. Memoized, so a
 * key press re-renders only the rows whose state changed.
 */
const ApplicationRow = memo(function ApplicationRow(
  props: ListRowState & {
    row: TrackerRow;
    columns: readonly Column[];
    density: Density;
    onActivate: (id: number) => void;
    onToggle: (id: number, shiftKey: boolean) => void;
    onQuickMarkNoReply?: ((id: number) => void) | undefined;
    quickActionBusy?: boolean;
  },
) {
  const { row } = props;
  const detailId = useListDetailRegionId();
  const shows = (column: Column) => props.columns.includes(column);
  const status = describeStatus(row);
  const tags = shows("tags") && row.tags.length > 0 ? row.tags.join(", ") : "";
  // Two lines a column, so the company keeps its room beside the dates.
  const stage = shows("status") || shows("since");
  const timing = shows("next") || shows("applied");
  const press = useRowPress(row.id, props.onActivate, props.onToggle);
  // Wide rows fill their third column with the next step: the scheduled
  // one, else what the stage waits on, so no row ends in empty width.
  const next = shows("next") ? describeNext(row) : null;
  // A narrow list has no timing column, so the status column's second line
  // carries the next step instead of "Since": when it is due, or how long
  // a Quiet row has gone without news.
  const narrowNext =
    timing && next
      ? row.nextAt
        ? { text: describeDue(row.nextAt), title: row.nextTitle ?? "" }
        : row.status === "applied" && next.act
          ? { text: next.text, title: next.text }
          : null
      : null;
  const overdue = row.nextAt && Date.parse(row.nextAt) <= Date.now();
  const hasQuickNoReply = Boolean(props.onQuickMarkNoReply);
  return (
    <li
      className="@container/approw relative min-w-0"
      data-index={props.index}
      data-list-row-id={row.id}
      ref={props.measureRef}
      {...listRowPlacement(props)}
    >
      <ListRowCheck
        align="center"
        checked={props.checked}
        id={row.id}
        label={`${row.company}, ${row.title}`}
        onToggle={props.onToggle}
      />
      <SelectableRow
        aria-controls={detailId}
        // Named from its data, the same at every width: the narrow row
        // folds its next step into the status column.
        aria-label={[
          row.company,
          row.title,
          tags,
          shows("status") ? status.label : null,
          shows("since") ? describeSince(row) : null,
          next?.text,
        ]
          .filter(Boolean)
          .join(", ")}
        className={cn(
          applicationRowGridClassName(stage, timing),
          LIST_ROW_SELECT_PAD_CLASS,
          hasQuickNoReply && "pr-32",
          props.density === "compact" ? "py-1.5" : "py-3",
        )}
        onClick={press.onClick}
        onMouseDown={press.onMouseDown}
        selected={props.active}
        checked={props.checked}
        tabIndex={props.active ? 0 : -1}
      >
        <span className="grid min-w-0">
          <span className="truncate font-semibold" title={row.company}>
            {row.company}
          </span>
          <span
            className="line-clamp-2 text-(length:--text-small) leading-5 text-foreground-soft"
            title={tags ? `${row.title} · ${tags}` : row.title}
          >
            {row.title}
            {tags ? ` · ${tags}` : ""}
          </span>
        </span>
        {stage ? (
          <span className="grid min-w-0 justify-items-start gap-0.5 text-(length:--text-small) leading-5">
            {shows("status") ? (
              <TrackerBadge className="whitespace-nowrap" status={status} />
            ) : null}
            {narrowNext ? (
              <span
                className={cn("max-w-full truncate font-medium @2xl/approw:hidden", overdue && "text-(--warning-text)")}
                data-narrow-next
                title={narrowNext.title}
              >
                {narrowNext.text}
              </span>
            ) : null}
            {shows("since") ? (
              <span
                className={cn(
                  "text-foreground-soft",
                  narrowNext && "hidden @2xl/approw:inline",
                )}
              >
                {describeSince(row)}
              </span>
            ) : null}
          </span>
        ) : null}
        {timing ? (
          // Only where the list is wide enough to give it room: at 1024 a
          // mostly empty third column took the company's and title's width.
          <span
            className={cn(
              "min-w-0 gap-0.5 text-(length:--text-small) leading-5",
              stage ? "hidden @2xl/approw:grid" : "grid",
            )}
          >
            {next ? (
              <span
                className={cn(
                  "truncate",
                  next.act ? "font-medium" : "text-foreground-soft",
                  overdue && "text-(--warning-text)",
                )}
                data-next-step={next.act ? "act" : "wait"}
                title={next.text}
              >
                {next.text}
              </span>
            ) : null}
            {/* One date per row: an application still at Applied already
                says "Since" that day. */}
            {shows("applied") &&
            row.appliedAt &&
            !(
              shows("since") &&
              row.status === "applied" &&
              formatDay(row.statusAt) === formatDay(row.appliedAt)
            ) ? (
              <span className="text-foreground-soft">
                Applied {formatDay(row.appliedAt)}
              </span>
            ) : null}
          </span>
        ) : null}
      </SelectableRow>
      {props.onQuickMarkNoReply ? (
        <div
          className="absolute inset-y-0 right-3 z-10 flex items-center"
          data-row-quick-action
        >
          <Button
            aria-label={`Mark ${row.title} at ${row.company} as no reply`}
            data-row-mark-no-reply
            disabled={props.quickActionBusy}
            onClick={(event) => {
              event.stopPropagation();
              props.onQuickMarkNoReply?.(row.id);
            }}
            size="toolbar"
            title="Close as No reply (receipts and history are preserved)"
            type="button"
            variant="outline"
          >
            Mark no reply
          </Button>
        </div>
      ) : null}
    </li>
  );
});

/**
 * The row box: the same flat divider rows as every other list (no rounded
 * card of its own), with the columns the person chose.
 */
/**
 * The status column fits the longest status chip ("Sent? Check the site",
 * "Filling in the form") whole, at every width: the company and title
 * truncate first, a chip never does.
 */
function applicationRowGridClassName(stage: boolean, timing: boolean) {
  return cn(
    "grid w-full items-center gap-3 rounded-none border-x-0 border-t-0 border-b border-b-(--surface-panel-border) pr-4 text-left text-sm focus-visible:z-10",
    stage && timing
      ? "grid-cols-[minmax(8rem,1fr)_9.5rem] @2xl/approw:grid-cols-[minmax(14rem,1.65fr)_9.5rem_minmax(10rem,1fr)]"
      : stage
        ? "grid-cols-[minmax(8rem,1fr)_9.5rem]"
        : timing
          ? "grid-cols-[minmax(10rem,1fr)_minmax(11rem,1fr)]"
          : "grid-cols-1",
  );
}

/** A loading row laid out like `ApplicationRow` with the same columns. */
function ApplicationRowSkeleton(props: {
  columns: readonly Column[];
  density: Density;
  index: number;
}) {
  const shows = (column: Column) => props.columns.includes(column);
  const stage = shows("status") || shows("since");
  const timing = shows("next") || shows("applied");
  const widths = ["w-2/5", "w-1/2", "w-1/3", "w-3/5"] as const;
  return (
    <li
      aria-hidden="true"
      className="@container/approw min-w-0"
      data-list-row-skeleton
    >
      <div
        className={cn(
          applicationRowGridClassName(stage, timing),
          "px-4",
          props.density === "compact" ? "py-1.5" : "py-3",
        )}
      >
        <span className="grid min-w-0">
          <span className="flex h-5 items-center">
            <span
              className={cn(
                "skeleton block h-3",
                widths[props.index % widths.length],
              )}
            />
          </span>
          <span className="flex h-4 items-center">
            <span className="skeleton block h-2.5 w-3/5" />
          </span>
        </span>
        {stage ? (
          <span className="grid gap-0.5">
            {shows("status") ? (
              <span className="skeleton block h-5 w-20" />
            ) : null}
            {shows("since") ? (
              <span className="flex h-4 items-center">
                <span className="skeleton block h-2.5 w-16" />
              </span>
            ) : null}
          </span>
        ) : null}
        {timing ? (
          <span
            className={cn(
              "gap-0.5",
              stage ? "hidden @2xl/approw:grid" : "grid",
            )}
          >
            {shows("next") ? (
              <span className="flex h-4 items-center">
                <span className="skeleton block h-2.5 w-28" />
              </span>
            ) : null}
            {shows("applied") ? (
              <span className="flex h-4 items-center">
                <span className="skeleton block h-2.5 w-20" />
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
    </li>
  );
}

/**
 * With no applications yet, the empty list leads to the step that comes
 * next from where the person is. Opening a shortlist doesn't start Apply.
 */
function useFirstApplicationStep(empty: boolean): {
  label: string;
  detail: string;
  to: string;
} {
  const stages = useStageCounts(empty);
  const setup = useLaunchReads().context?.profileSetupState?.status ?? null;
  if (setup === "not_started" || setup === "in_progress")
    return {
      label: setup === "not_started" ? "Set up your profile" : "Finish setup",
      detail:
        "Set up your profile so Apply can use your details on job applications.",
      to: "/job-finder/profile/setup",
    };
  if (stages && stages.resume > 0)
    return {
      label: `See ${plural(stages.resume, "approved job")}`,
      detail: "Choose a job in Shortlisted and select Apply to track it here.",
      to: "/job-finder/review-queue?tab=approved",
    };
  if (stages && stages.shortlisted > 0)
    return {
      label: `See ${plural(stages.shortlisted, "shortlisted job")}`,
      detail:
        "Choose a job and select Apply. Resume approval is optional except for Aggressive drafts.",
      to: "/job-finder/review-queue",
    };
  if (stages && stages.found > 0)
    return {
      label: "Sort found jobs",
      detail:
        "Shortlist a job to prepare a resume. Track it here when you start Apply.",
      to: JOB_FINDER_ROUTE_PATHS.discovery,
    };
  return {
    label: "Find jobs",
    detail:
      "Find a job and add it to Shortlisted. Applications appear here when you start Apply.",
    to: JOB_FINDER_ROUTE_PATHS.discovery,
  };
}
