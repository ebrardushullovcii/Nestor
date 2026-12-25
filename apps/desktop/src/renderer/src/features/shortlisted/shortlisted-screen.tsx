import { cn } from "@renderer/lib/cn";
import {
  ShortlistStatusSchema,
  normalizeEmployerKey,
  type ApplyEmployerNeedsYouNotice,
  type ApplyJobSkip,
  type ApplicationWorkState,
  type JobSelectionInput,
  type JobStageCounts,
  type ShortlistedPage,
  type ShortlistedRow,
  type ShortlistStatus,
} from "@nestor/contracts";
import { ChevronRight, X } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { FitText } from "@renderer/components/ui/fit-text";
import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useToast } from "@renderer/components/ui/toast";
import { HintTip } from "@renderer/components/ui/tooltip";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import { useAssistantContextSource } from "@renderer/features/job-finder/assistant/assistant-provider";
import {
  ASSISTANT_PANEL,
  isEditableShortcutTarget,
} from "@renderer/lib/shortcut-events";
import {
  describeEmployerPacing,
  describeFit,
  Fit,
  isSelected,
  isSelecting,
  ListDetailLayout,
  ListPane,
  ListRowFrame,
  modShortcut,
  NO_SELECTION,
  CountFigure,
  countText,
  plural,
  stepSelectAll,
  toggleSelection,
  useDetailSheet,
  useListKeys,
  useSelectAllCount,
  type ListRowState,
  besideList,
} from "@renderer/features/job-lists";

import {
  applyFailed,
  endedLabelOf,
  canApplyToJob,
  selectedApplyTitle,
  shortlistedBadge,
  LEVEL_HINT,
  LEVEL_LABEL,
  POSTING_LABEL,
} from "./resume-format";
import { ApprovedSettledStatus, RowStatusMark } from "./calm-status";
import { ResumePane } from "./resume-pane";
import { ShortlistStatusFilter } from "./shortlist-status-filter";
import {
  runBulkRewriteSelected,
  ShortlistedBulkConfirmActions,
} from "./shortlisted-bulk-actions";
import { describeError, usePrefetchResumes, useResume } from "./use-resume";
import {
  useShortlistTab,
  type ShortlistedSort,
  type Tab,
} from "./use-shortlist-tab";
import { describeEmployerPacingHint } from "../job-lists/job-format";
import { ListEmpty } from "../job-lists/list-empty";
import { linkedJobOrder } from "../job-lists/linked-job-order";
import { readListView, useListContinuity } from "../job-lists/use-list-continuity";
import { useAssistantListView } from "../job-lists/use-assistant-list-view";
import { savedJobHref } from "../job-finder/lib/job-finder-route-hrefs";
import { hasOpenJobFinderOverlays } from "../job-finder/lib/job-finder-overlay-ownership";
import { useEffectWhileKeptRouteShown } from "../job-finder/lib/kept-route-visibility";
import { applyFailureLine } from "../applications/apply-failure";
import { aiAccessStep } from "../applications/ai-access-wait";
import { useStoredSettings } from "../profile-store/use-stored-settings";

type RetryGroup = "failures" | "postings";

const BLOCKER_DISMISSED_STORAGE_KEY = "nestor.shortlisted-blocker-dismissed-v1";

function readDismissedBlockerKey(): string | null {
  try {
    return window.sessionStorage.getItem(BLOCKER_DISMISSED_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeDismissedBlockerKey(key: string | null): void {
  try {
    if (key === null) {
      window.sessionStorage.removeItem(BLOCKER_DISMISSED_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(BLOCKER_DISMISSED_STORAGE_KEY, key);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}
type RecheckScope = "all" | "unverified" | "settled";

function isUnverifiedPostingRetry(row: ShortlistedRow): boolean {
  return (
    row.resume?.state === "failed" &&
    Boolean(row.resume.recoverableRead) &&
    !(row.application && !applyFailed(row.application))
  );
}

function isSettledPostingRetry(row: ShortlistedRow): boolean {
  return (
    row.resume?.state === "failed" &&
    Boolean(row.resume.postingResult) &&
    !row.resume.recoverableRead
  );
}

function retryGroup(row: ShortlistedRow): RetryGroup | null {
  if (row.resume?.state !== "failed") return null;
  if (
    row.resume.recoverableRead &&
    row.application &&
    !applyFailed(row.application)
  )
    return null;
  return row.resume.postingResult || row.resume.recoverableRead
    ? "postings"
    : "failures";
}

/**
 * Whether the pane still shows the job selected before. Approving or applying
 * in that moment would act on one the person has not seen.
 */
const showsAnotherJob = (now: {
  activeId: number | null;
  displayedJobId: number | null;
}) => now.displayedJobId !== null && now.displayedJobId !== now.activeId;

/**
 * What stands between the open job and Approve or Apply: text that is not
 * saved (a cover letter, a request for changes, a line in Changes, a new
 * section's title) or a letter still being written. They would use the older
 * version, however they are pressed. The editors mark themselves, and keep
 * the mark while another view hides them.
 */
const unsavedText = () =>
  document
    .querySelector("main [data-resume-job-id] [data-unsaved-text]")
    ?.getAttribute("data-unsaved-text") ?? null;

const FILTER_ID = "shortlisted-filter";

/**
 * The sidebar's "to review" count leaves out the jobs Apply already handles.
 * The To review tab counts the same, and names the ones it still lists.
 */
function shortlistTabCounts(counts: ShortlistedPage["counts"]) {
  const toReview =
    (counts as JobStageCounts).shortlistedToReview ?? counts.shortlisted;
  return {
    toReview,
    withApply: Math.max(0, counts.shortlisted - toReview),
  };
}

const existingApplication: Record<ApplicationWorkState, string> = {
  queued: "This application is already queued.",
  running: "Apply is already working on this job.",
  needs_you: "This application is waiting for you.",
  ready: "This application is ready to send.",
  submitting: "This application is being sent.",
  submitted: "This application was already sent.",
  stopped: "This application was stopped.",
  skipped: "Apply already skipped this posting.",
  blocked: "This application is blocked.",
  failed: "An earlier application failed.",
  uncertain: "An earlier send has an uncertain outcome.",
  closed: "The posting is closed.",
};

function skippedApplyReason(job: ApplyJobSkip): string {
  switch (job.reason) {
    case "job_missing":
      return "This job no longer exists.";
    case "job_moved":
      return "This job has left Shortlisted.";
    case "resume_waiting":
      return job.detail || "Its resume is still being written.";
    case "resume_approval_required":
      return (
        job.detail ||
        "Review the proposed assumptions and approve this Aggressive resume before applying."
      );
    case "resume_failed":
    case "application_exists":
      if (job.postingResult)
        return `${POSTING_LABEL[job.postingResult.category]}. ${job.postingResult.reason}`;
      // An Apply-ready read failure can also have an existing application.
      // The receipt carries its state and detail, but no recoverableRead flag.
      return [
        job.applicationState
          ? existingApplication[job.applicationState]
          : job.reason === "resume_failed"
            ? "Resume writing failed."
            : "An application already exists for this job.",
        job.detail,
      ]
        .filter(Boolean)
        .join(" ");
    case "employer_needs_you":
      return (
        job.detail ||
        "This employer already has unresolved Needs you items on sibling applications."
      );
    case "employer_pacing_limit":
      return (
        job.detail ||
        "Reached your per-employer weekly pacing limit. Change this in Settings > Applying."
      );
    case "site_quota_cooldown":
      return (
        job.detail ||
        "This site reported an application quota limit and is paused briefly."
      );
  }
}

function parseShortlistStatusParam(
  value: string | null,
): ShortlistStatus | undefined {
  if (!value) return undefined;
  const parsed = ShortlistStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Shortlisted: Apply can use an existing resume or prepare one on demand.
 * Approval covers a finished resume and is required for Aggressive drafts.
 */
export function ShortlistedScreen() {
  const { dismissToast, showToast } = useToast();
  const [searchParams] = useSearchParams();
  const navigationKey = useLocation().key;
  const [saved] = useState(() => searchParams.size ? null : readListView("reviewQueue"));
  const stored = saved?.view;
  const requestedTab = searchParams.get("tab");
  const requestedStatus = parseShortlistStatusParam(searchParams.get("status"));
  // `?tab=approved` opens the Approved list (Home's "Apply to approved jobs");
  // `?status=<ShortlistStatus>` targets a specific status filter from Home.
  const [tab, chooseTab] = useState<Tab>(() =>
    requestedTab === "approved" || stored?.tab === "resume" ? "resume" : "shortlisted",
  );
  const [text, setText] = useState(typeof stored?.text === "string" ? stored.text.slice(0, 200) : "");
  const [companyFilter, setCompanyFilter] = useState<string | null>(null);
  const [shortlistStatus, setShortlistStatus] = useState<
    ShortlistStatus | undefined
  >(() => requestedStatus ?? ShortlistStatusSchema.safeParse(stored?.shortlistStatus).data);
  const filtered = Boolean(text || companyFilter || shortlistStatus);
  const [sort, setSort] = useState<ShortlistedSort>(stored?.sort === "recent" ? "recent" : "best_fit");
  const [linkedRow, setLinkedRow] = useState<{ id: number; stage: Tab } | null>(
    null,
  );
  // The paper needs its width: beside a narrowed list where the split can
  // give it complete lines at a readable scale, and as a sheet over the list
  // where it cannot (1024 wide, or beside the docked assistant).
  const reading = useReadingLayout();
  const sheet = useDetailSheet({ always: reading.sheet });
  // Approve (A) on the open draft keeps it open and its row settled in place
  // ("Approved ✓") until the person opens another row or tab, so J moves to
  // the real next row instead of the list re-picking one under them.
  const [settled, setSettled] = useState<{
    row: ShortlistedRow;
    stage: Tab;
    /** Where the row stood: before this row id, or at this index. */
    beforeId: number | null;
    index: number;
  } | null>(null);
  const options = {
    tab,
    text,
    company: companyFilter,
    sort,
    shortlistStatus,
    linkedRow,
    settled: settled ? { id: settled.row.id, stage: settled.stage } : null,
    close: sheet.close,
  };
  const tabs = {
    shortlisted: useShortlistTab("shortlisted", options),
    resume: useShortlistTab("resume", options),
  };
  const {
    list: storeList,
    filter,
    activeId,
    setActiveId,
    selection,
    setSelection,
    scroll,
    waiting,
  } = tabs[tab];
  const linkedId = !filtered && linkedRow?.stage === tab ? linkedRow.id : null;
  const { rows: orderedRows, pinned: pinnedLink } = useMemo(
    () => linkedJobOrder(storeList.rows, linkedId, sort, storeList.nextCursor !== null),
    [storeList.rows, linkedId, sort, storeList.nextCursor],
  );
  const settledHere = settled?.stage === tab ? settled : null;
  const settledRows = useMemo(() => {
    if (!settledHere || orderedRows.some((row) => row.id === settledHere.row.id))
      return orderedRows;
    const rows = [...orderedRows];
    const at =
      settledHere.beforeId === null
        ? -1
        : rows.findIndex((row) => row.id === settledHere.beforeId);
    rows.splice(
      at >= 0 ? at : Math.min(settledHere.index, rows.length),
      0,
      settledHere.row,
    );
    return rows;
  }, [settledHere, orderedRows]);
  const list =
    settledRows === storeList.rows ? storeList : { ...storeList, rows: settledRows };
  // Leaving the settled row (another row, another tab, a new filter) lets
  // the list catch up with the store.
  useEffect(() => {
    if (settled && (settled.stage !== tab || activeId !== settled.row.id))
      setSettled(null);
  }, [settled, tab, activeId]);
  const { getScroller } = reading;
  const setTab = useCallback(
    (next: Tab) => {
      if (tab === next) return;
      const node = getScroller();
      if (node && !waiting) scroll.current = node.scrollTop;
      chooseTab(next);
    },
    [getScroller, scroll, tab, waiting],
  );
  // ListPane reveals newly active rows. Restore the person's own viewport
  // afterwards, even if they scrolled well away from the open resume.
  useEffect(() => {
    const node = getScroller();
    if (node && !waiting) node.scrollTop = scroll.current;
  }, [getScroller, scroll, waiting]);
  useEffect(() => {
    if (filtered) setLinkedRow(null);
  }, [filtered]);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // Keep the resume in front when the window narrows. Opening Assistant
  // should leave the chat visible until the person opens a row again.
  const readingWas = useRef<boolean | null>(null);
  const { setOpen: setSheetOpen } = sheet;
  useEffect(() => {
    if (!reading.measured) return;
    const was = readingWas.current;
    readingWas.current = reading.sheet;
    if (
      was === false &&
      reading.sheet &&
      activeIdRef.current !== null &&
      document.documentElement.dataset.assistantSidebar !== "docked"
    )
      setSheetOpen(true);
  }, [reading.measured, reading.sheet, setSheetOpen]);
  const [busy, setBusy] = useState<
    | "rewrite"
    | "approve"
    | "approve_apply"
    | "apply"
    | "move"
    | "failures"
    | "postings"
    | null
  >(null);
  const { settings: storedSettings } = useStoredSettings();
  const sendsAutomatically =
    storedSettings?.applicationAutomationMode === "autonomous_submit";
  const [applySkips, setApplySkips] = useState<ApplyJobSkip[]>([]);
  const [applyEmployerNotices, setApplyEmployerNotices] = useState<
    ApplyEmployerNeedsYouNotice[]
  >([]);
  const [dismissedBlockerKey, setDismissedBlockerKeyState] = useState<
    string | null
  >(() => readDismissedBlockerKey());
  const setDismissedBlockerKey = useCallback((next: string | null) => {
    setDismissedBlockerKeyState(next);
    writeDismissedBlockerKey(next);
  }, []);
  const [blockersExpanded, setBlockersExpanded] = useState(false);
  const dismissBlockersButtonRef = useRef<HTMLButtonElement | null>(null);
  const showBlockersButtonRef = useRef<HTMLButtonElement | null>(null);
  const pendingBlockerFocusRef = useRef<"show" | "dismiss" | null>(null);
  const approvalPending = useRef(false);
  const hasTargetedRoute =
    requestedTab === "approved" ||
    requestedTab === "shortlisted" ||
    requestedStatus !== undefined;
  const handledRouteKey = useRef<string | null>(null);
  useEffectWhileKeptRouteShown(() => {
    if (!hasTargetedRoute) return;
    if (handledRouteKey.current === navigationKey) return;
    handledRouteKey.current = navigationKey;
    const destination = requestedTab === "approved" ? "resume" : "shortlisted";
    setTab(destination);
    setShortlistStatus(requestedStatus);
    setCompanyFilter(null);
    setText("");
    tabs[destination].setSelection(NO_SELECTION);
    setSheetOpen(false);
  }, [hasTargetedRoute, requestedTab, requestedStatus, navigationKey, setSheetOpen]);
  useListContinuity({
    name: "reviewQueue", initial: saved, view: { tab, text, sort, shortlistStatus },
    sheet: sheet.open, openSheet: () => setSheetOpen(true),
    getScroller, activeId, activate: setActiveId, list,
  });
  const view = useResume(activeId);
  usePrefetchResumes(list.rows, activeId, !list.loading);
  const [displayedJobId, setDisplayedJobId] = useState<number | null>(null);
  const visualActiveId =
    activeId !== null && displayedJobId !== null && list.rows.some((row) => row.id === displayedJobId)
      ? displayedJobId
      : activeId;
  const {
    selectedCount,
    counting,
    total: matching,
    totalCapped,
  } = useSelectAllCount({
    key: JSON.stringify([filter, list.counts[tab]]),
    selection,
    total: list.total,
    totalCapped: list.totalCapped,
    count: () =>
      window.nestor.jobs
        .run("count_jobs", filter)
        .then((result) => result.total),
  });
  const selectedText = `${selectedCount.toLocaleString()}${
    totalCapped && selection.all ? "+" : ""
  }`;
  const readyRows = list.rows.filter(
    (row) =>
      row.resume?.state === "ready" && row.resume.level !== "aggressive",
  );
  const readyAggressiveRows = list.rows.filter(
    (row) =>
      row.resume?.state === "ready" && row.resume.level === "aggressive",
  );
  const readyAggressiveTotal =
    list.readyAggressiveResumeCount ?? list.statusCounts?.needs_approval ?? 0;
  const readyTotal = Math.max(
    0,
    (list.readyResumeCount ?? 0) - readyAggressiveTotal,
  );
  const bulkReadyRows = list.rows.filter((row) => row.canApplyInBulk);
  const bulkReadyTotal = list.bulkApplyReadyCount ?? 0;
  const employerBlockers = list.employerNeedsYouBlockers ?? [];
  const unblockedBulkTotal =
    list.bulkApplyReadyWithoutEmployerBlockersCount ?? bulkReadyTotal;
  const blockedBulkCount = Math.max(0, bulkReadyTotal - unblockedBulkTotal);
  // The dismissal follows the blocked employers and their open Needs-you
  // tasks only. Bulk totals and waiting counts move whenever background
  // Search, Daily Run or resume writing finishes another job, and must not
  // reopen a banner the person closed.
  const employerBlockerKey =
    employerBlockers.length > 0 && blockedBulkCount > 0
      ? employerBlockers
          .map((b) => {
            const taskIds = [...(b.taskIds ?? [])]
              .sort((left, right) => left - right)
              .join(",");
            const prompts = [...(b.samplePrompts ?? [])].sort().join("\u001f");
            return `${b.employerKey}:${b.openTaskCount}:${taskIds}:${prompts}`;
          })
          .sort()
          .join("|")
      : null;
  useEffect(() => {
    if (
      list.countsKnown &&
      !list.loading &&
      (employerBlockers.length === 0 || employerBlockerKey === null)
    ) {
      setDismissedBlockerKey(null);
      setBlockersExpanded(false);
    }
  }, [
    list.countsKnown,
    list.loading,
    employerBlockers.length,
    employerBlockerKey,
    setDismissedBlockerKey,
  ]);
  useEffect(() => {
    const next = pendingBlockerFocusRef.current;
    if (!next) return;
    if (next === "show" && employerBlockerKey !== null && dismissedBlockerKey === employerBlockerKey) {
      pendingBlockerFocusRef.current = null;
      showBlockersButtonRef.current?.focus();
    } else if (next === "dismiss" && employerBlockerKey !== null && dismissedBlockerKey !== employerBlockerKey) {
      pendingBlockerFocusRef.current = null;
      dismissBlockersButtonRef.current?.focus();
    }
  }, [dismissedBlockerKey, employerBlockerKey]);
  const activeRow = list.rows.find((row) => row.id === activeId);
  const lastDisplayedRowRef = useRef<ShortlistedRow | undefined>(undefined);
  // Keep ResumePane's row-derived notices (application failure, employer Needs you)
  // matched to `view.job.id` across list reloads or filter switches so banners
  // never flicker out for a frame and reflow CompactNoteStrip / the paper.
  const displayedRow =
    (view.job ? list.rows.find((row) => row.id === view.job!.id) : activeRow) ??
    (view.job && lastDisplayedRowRef.current?.id === view.job.id
      ? lastDisplayedRowRef.current
      : undefined);
  if (displayedRow) lastDisplayedRowRef.current = displayedRow;
  // Explicit selections and exclusions only come from loaded rows.
  const readySelected = selection.all
    ? Math.max(
        0,
        readyTotal -
          readyRows.filter((row) => selection.ids.has(row.id)).length,
      )
    : readyRows.filter((row) => selection.ids.has(row.id)).length;
  const aggressiveSelected = selection.all
    ? Math.max(
        0,
        readyAggressiveTotal -
          readyAggressiveRows.filter((row) => selection.ids.has(row.id)).length,
      )
    : readyAggressiveRows.filter((row) => selection.ids.has(row.id)).length;
  const applySelected = selection.all
    ? Math.max(
        0,
        bulkReadyTotal -
          bulkReadyRows.filter((row) => selection.ids.has(row.id)).length,
      )
    : // Ticked rows count by bulk eligibility whether one or many are ticked,
      // so ticking another row never lowers the count. Per-job retries stay
      // on the open job's Apply in the detail pane.
      bulkReadyRows.filter((row) => selection.ids.has(row.id)).length;
  // An explicit selection is fully loaded. Select-all can span pages, so
  // don't present a partial count as the size of a company-wide batch.
  const selectedByEmployer = new Map<string, {
    company: string; count: number; remaining: number;
  }>();
  if (applySelected > 1 && (!selection.all || list.rows.length >= list.total)) {
    for (const row of bulkReadyRows) {
      if (!row.employerPacing || selection.ids.has(row.id) === selection.all) continue;
      const key = normalizeEmployerKey(row.company);
      if (!key) continue;
      const { limit, used } = row.employerPacing;
      const entry = selectedByEmployer.get(key) ?? {
        company: row.company, count: 0, remaining: Math.max(0, limit - used),
      };
      entry.count++;
      selectedByEmployer.set(key, entry);
    }
  }
  const overLimit = [...selectedByEmployer.values()].filter(({ count, remaining }) => count > remaining);
  const notReadyToApprove = Math.max(
    0,
    selectedCount - readySelected - aggressiveSelected,
  );
  const selecting = isSelecting(selection);
  const retryCounts = { failures: 0, postings: 0 };
  if (!selecting || selection.all)
    Object.assign(retryCounts, list.resumeRetryCounts);
  if (selecting) {
    for (const row of list.rows) {
      const group = retryGroup(row);
      if (group && selection.ids.has(row.id))
        retryCounts[group] += selection.all ? -1 : 1;
    }
  }
  let unverifiedPostings = 0;
  if (!selecting || selection.all) {
    unverifiedPostings =
      shortlistStatus && shortlistStatus !== "unverified"
        ? 0
        : Math.min(retryCounts.postings, list.statusCounts?.unverified ?? 0);
  }
  if (selecting) {
    for (const row of list.rows) {
      if (isUnverifiedPostingRetry(row) && selection.ids.has(row.id))
        unverifiedPostings += selection.all ? -1 : 1;
    }
  }
  unverifiedPostings = Math.max(
    0,
    Math.min(retryCounts.postings, unverifiedPostings),
  );
  // Ticked jobs Write again can restart: written drafts and plain failures.
  const rewritableSelected = selecting
    ? readySelected + aggressiveSelected + Math.max(0, retryCounts.failures)
    : 0;
  const settledExcludedPostings = Math.max(
    0,
    retryCounts.postings - unverifiedPostings,
  );
  const [recheckConfirm, setRecheckConfirm] = useState<{
    scope: RecheckScope;
    count: number;
    unverified: number;
    excluded: number;
  } | null>(null);

  // Arriving with nothing to review while approved jobs wait opens Approved,
  // where the jobs are. A link, a tab or an Assistant view chooses for itself.
  const [arriving, setArriving] = useState(false);
  const choosesTab =
    hasTargetedRoute || searchParams.has("jobId") || searchParams.has("job") || searchParams.has("jobs");
  useEffectWhileKeptRouteShown(() => {
    if (!choosesTab) setArriving(true);
  }, [choosesTab, navigationKey]);
  useEffect(() => {
    if (!arriving || list.loading) return;
    setArriving(false);
    if (
      tab === "shortlisted" &&
      text === "" &&
      list.counts.shortlisted === 0 &&
      list.counts.resume > 0
    )
      setTab("resume");
  }, [arriving, list.loading, list.counts, tab, text]);

  // A job asked for by link (`?jobId=`) stays open in its own tab.
  const linkedJob = Number(searchParams.get("jobId") ?? searchParams.get("job") ?? "");
  const navigate = useNavigate();
  const handledLinkedJobKey = useRef<string | null>(null);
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
      if (job.stage !== "shortlisted" && job.stage !== "resume") {
        void navigate(savedJobHref(job.id, job.stage), { replace: true });
        return;
      }
      setLinkedRow({ id: job.id, stage: job.stage });
      setShortlistStatus(undefined);
      // A kept-alive employer filter must never hide the linked job.
      setCompanyFilter(null);
      tabs[job.stage].setActiveId(job.id);
      setTab(job.stage);
      setText("");
      setSheetOpen(true);
    }).catch((error: unknown) => {
      if (live) {
        settled = true;
        showToast({ title: describeError(error), tone: "warning" });
      }
    });
    return () => {
      live = false;
      if (!settled && handledLinkedJobKey.current === requestKey) {
        handledLinkedJobKey.current = null;
      }
    };
  }, [linkedJob, navigationKey, navigate, setSheetOpen, showToast]);

  useAssistantListView(searchParams.get("jobs"), {
    requestId: navigationKey,
    setSelection,
    current: { stage: tab, text },
    applyView(view) {
      const nextTab = view.stage ?? tab;
      if (nextTab !== "shortlisted" && nextTab !== "resume") return false;
      const changed =
        nextTab !== tab || (view.text !== undefined && view.text !== text);
      setTab(nextTab);
      setShortlistStatus(undefined);
      if (view.text !== undefined) setText(view.text);
      return changed;
    },
  });

  const latest = useRef({
    tabs,
    list,
    activeId,
    displayedJobId,
    view,
    selection,
    tab,
    text,
    filter,
    sort,
    busy,
  });
  latest.current = { tabs, list, activeId, displayedJobId, view, selection, tab, text, filter, sort, busy };
  useAssistantContextSource("shortlisted", () => {
    const { list, activeId, view, selection, tab, text } = latest.current;
    return {
      screen: "review_queue",
      focus:
        activeId === null
          ? null
          : {
              kind: "job",
              id: String(activeId),
              label: view.job?.title ?? null,
            },
      list: {
        listKind: "shortlist",
        selectedIds: list.rows
          .filter((row) => isSelected(selection, row.id))
          .map((row) => String(row.id)),
        displayedIds: list.rows.map((row) => String(row.id)),
        filteredIds: [],
        totalFilteredCount: list.total,
        // Name the tab and both counts: an empty tab is not a filter.
        filterSummary: JSON.stringify({
          stage: tab,
          tab: tab === "shortlisted" ? "To review" : "Approved",
          ...shortlistTabCounts(list.counts),
          approved: list.counts.resume,
          shortlistStatus: latest.current.filter.shortlistStatus,
          text,
          allSelected: selection.all,
          except: selection.all ? [...selection.ids] : [],
          // Select all spans unloaded rows too: the Assistant acts on this
          // exact choice, as the list's own bulk actions do.
          ...(selection.all
            ? {
                selection: {
                  filter: latest.current.filter,
                  except: [...selection.ids],
                },
              }
            : {}),
        }),
        campaignId: null,
      },
      editor:
        activeId === null
          ? null
          : {
              editor: "resume",
              draftId: view.draft?.id ?? null,
              draftVersion: 0,
              selection: null,
              jobId: String(activeId),
              savedRevision: view.resume?.updatedAt ?? null,
              hasUnsavedEdits:
                view.dirty ||
                view.saveStatus === "saving" ||
                view.saveStatus === "failed",
              mode: view.resume?.level === "original" ? "original" : "editable",
            },
    };
  });

  /** The resume pane always acts on the open job. Only the list and its
   * explicitly labelled batch actions can use checked rows. */
  const target = useCallback((selected: boolean): JobSelectionInput | null => {
    const { selection, activeId, filter } = latest.current;
    if (!selected) return activeId === null ? null : { ids: [activeId] };
    if (selection.all)
      return { filter, except: [...selection.ids] };
    return selection.ids.size > 0 ? { ids: [...selection.ids] } : null;
  }, []);

  /** Whether an action takes in the open job before its text is saved; says so. */
  const waitsForText = useCallback(
    (input: JobSelectionInput, readyOnly = false): boolean => {
      const { activeId, list } = latest.current;
      const text = activeId === null ? null : unsavedText();
      if (activeId === null || text === null) return false;
      const included =
        "ids" in input
          ? input.ids.includes(activeId)
          : !input.except?.includes(activeId) &&
            (!readyOnly ||
              list.rows.some((row) => row.id === activeId && row.canApplyInBulk));
      if (!included) return false;
      showToast(
        text === "writing"
          ? {
              title: "The cover letter is still being written",
              description: "Approve and apply once it’s there.",
              tone: "warning",
            }
          : {
              title: "Save or cancel your text first",
              description:
                "What you wrote for the open job isn’t saved yet, so it wouldn’t be part of the application.",
              tone: "warning",
            },
      );
      return true;
    },
    [showToast],
  );

  /** Approves the open resume (it stays open, settled in place) or the
   * ticked ones; Approve & apply on the open one moves on to the next. */
  const approve = useCallback(
    async (
      options: {
        queueApply?: boolean;
        selected?: boolean;
        /**
         * Bulk approval of ticked Aggressive drafts, after the person confirmed
         * it in a dialog. Each is approved against the exact draft version read
         * here, so a draft rewritten meanwhile fails instead of being approved
         * unseen.
         */
        includeAggressive?: boolean;
      } = {},
    ) => {
      const { activeId, view, selection, tab, filter, sort, busy } =
        latest.current;
      if (busy !== null || approvalPending.current) return;
      const ticked = !!options.selected;
      if (!ticked && showsAnotherJob(latest.current)) return;
      const chosen = target(ticked);
      if (chosen && waitsForText(chosen)) return;
      if (!ticked && (activeId === null || view.resume?.state !== "ready"))
        return;
      const existing = !ticked
        ? latest.current.list.rows.find((row) => row.id === activeId)?.application
        : null;
      // Its own application carries on with the approved file: nothing new to queue.
      const waitingOnThePerson =
        existing?.lane === "needs_you" || existing?.lane === "parked";
      const continuing =
        waitingOnThePerson ||
        existing?.lane === "working" ||
        existing?.lane === "awaiting_approval";
      // The keys do what the pane's buttons do: on an application that ended
      // another way (its posting closed, skipped, sent) it offers no Apply.
      if (existing && !continuing && !applyFailed(existing)) return;
      const queueApply = options.queueApply && !continuing;
      approvalPending.current = true;
      setBusy(queueApply ? "approve_apply" : "approve");
      const approved: number[] = [];
      const failures = new Map<number, string>();
      const titles = new Map(
        latest.current.list.rows.map((row) => [row.id, row.title]),
      );
      let queuedCount = 0;
      let queueError: string | null = null;
      let skippedAggressive = 0;
      const includeAggressive = ticked && !!options.includeAggressive;
      // Aggressive job id -> the exact draft version this batch approves.
      const aggressiveVersions = new Map<number, string>();
      const pendingAggressive: number[] = [];
      try {
        const ids: number[] = [];
        if (ticked && selection.all) {
          // Resolve the selection before any approval moves rows or changes a cursor.
          let cursor: string | null = null;
          do {
            const page: ShortlistedPage = await window.nestor.resumes.run(
              "list_shortlisted",
              {
                ...filter,
                sort,
                cursor,
                limit: 200,
              },
            );
            for (const row of page.rows)
              if (
                isSelected(selection, row.id) &&
                row.resume?.state === "ready"
              ) {
                if (row.resume.level === "aggressive") {
                  if (includeAggressive) {
                    pendingAggressive.push(row.id);
                    titles.set(row.id, row.title);
                  } else skippedAggressive += 1;
                } else {
                  ids.push(row.id);
                  titles.set(row.id, row.title);
                }
              }
            cursor = page.nextCursor;
          } while (cursor !== null);
        } else if (ticked) {
          for (const id of selection.ids) {
            try {
              const candidate = await window.nestor.resumes.run("get_resume", {
                jobId: id,
              });
              if (
                candidate.job.stage === tab &&
                candidate.resume?.state === "ready"
              ) {
                if (candidate.resume.level === "aggressive") {
                  if (includeAggressive) {
                    ids.push(id);
                    aggressiveVersions.set(id, candidate.resume.updatedAt);
                    titles.set(id, candidate.job.title);
                  } else skippedAggressive += 1;
                } else {
                  ids.push(id);
                  titles.set(id, candidate.job.title);
                }
              }
            } catch (error) {
              failures.set(id, describeError(error));
            }
          }
        } else if (activeId !== null) ids.push(activeId);
        // Select-all pages carry no draft version: read each Aggressive
        // draft once so the approval names the version confirmed now.
        for (const id of pendingAggressive) {
          try {
            const candidate = await window.nestor.resumes.run("get_resume", {
              jobId: id,
            });
            if (
              candidate.resume?.state === "ready" &&
              candidate.resume.level === "aggressive"
            ) {
              ids.push(id);
              aggressiveVersions.set(id, candidate.resume.updatedAt);
            }
          } catch (error) {
            failures.set(id, describeError(error));
          }
        }
        if (ids.length === 0 && failures.size === 0)
          showToast({
            title:
              skippedAggressive > 0
                ? "Aggressive resumes need individual review"
                : "No resumes are ready to approve yet",
            description:
              skippedAggressive > 0
                ? "Open each Aggressive draft to review its proposed assumptions before approving."
                : "They stay in To review.",
          });
        for (const id of ids) {
          try {
            // Keep a conflict or a failed PDF local to this job. Flush just
            // before approval, including edits made during a long batch.
            await view.flush({ ids: [id] });
            const expectedUpdatedAt =
              !ticked && id === activeId
                ? view.latestUpdatedAt(id)
                : aggressiveVersions.get(id);
            await window.nestor.resumes.run("approve_resume", {
              jobId: id,
              ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
            });
            approved.push(id);
          } catch (error) {
            if (!ticked) throw error;
            failures.set(id, describeError(error));
          }
        }
        const jobFinder = (window.nestor as Partial<typeof window.nestor>)
          .jobFinder;
        if (queueApply && approved.length > 0 && jobFinder?.applyJobs) {
          try {
            const result = await jobFinder.applyJobs({
              selection: { ids: approved },
              ...(approved.length > 1 ? { bulk: true } : {}),
            });
            queuedCount = result.queued;
            setApplySkips(result.skipped);
            setApplyEmployerNotices(result.employerNeedsYouNotices ?? []);
            for (const id of result.queuedJobIds) applyWatch.current.add(id);
          } catch (error) {
            queueError = describeError(error);
          }
        }
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        const gone = new Set(approved);
        const settleId =
          !ticked && !queueApply && approved.length === 1 && !failures.size
            ? approved[0]!
            : null;
        const settleAt =
          settleId === null || latest.current.activeId !== settleId
            ? -1
            : latest.current.list.rows.findIndex((row) => row.id === settleId);
        if (settleAt >= 0) {
          // Plain Approve (A): the draft stays open and its row stays where
          // it was, marked approved, until the person moves on.
          const rows = latest.current.list.rows;
          const row = rows[settleAt]!;
          setSettled({
            row: {
              ...row,
              ...(row.resume
                ? { resume: { ...row.resume, approvedAt: new Date().toISOString() } }
                : {}),
            },
            stage: tab,
            beforeId: rows[settleAt + 1]?.id ?? null,
            index: settleAt,
          });
          void latest.current.tabs[tab].list.refresh();
        } else if (approved.length > 0) {
          const source = latest.current.tabs[tab];
          source.list.removeRows((id) => gone.has(id));
          // Removing rows invalidates any read started by the approval's
          // change event. Refresh once per batch for counts and the next row.
          void source.list.refresh();
          if (!failures.size && ticked) source.setSelection(NO_SELECTION);
        }
        setBusy(null);
        approvalPending.current = false;
        if (failures.size > 0) {
          const [first, message] = failures.entries().next().value!;
          // Keep only these jobs selected, without replacing a new selection
          // made while the earlier batch was running.
          latest.current.tabs[tab].setSelection((current) =>
            current === selection
              ? { all: false, ids: new Set(failures.keys()), anchor: null }
              : current,
          );
          showToast({
            id: "shortlisted-approve",
            title: `Approved ${plural(approved.length, "resume")}, ${failures.size} failed`,
            description: `${titles.get(first) ?? `Job ${first}`}: ${message}`,
            tone: "warning",
          });
        } else if (approved.length > 0) {
          if (queueError) {
            showToast({
              id: "shortlisted-approve",
              title:
                approved.length === 1 && !ticked
                  ? `Approved ${view.job?.title ?? "the resume"}, but couldn’t queue Apply`
                  : `Approved ${plural(approved.length, "resume")}, but couldn’t queue Apply`,
              description: queueError,
              tone: "warning",
            });
          } else if (continuing) {
            showToast({
              id: "shortlisted-approve",
              title: `Approved ${view.job?.title ?? "the resume"}`,
              description: waitingOnThePerson
                ? "Your application is still in Needs you. Finish the remaining steps there."
                : "Your application can continue with the approved file.",
              tone: "success",
            });
          } else if (queueApply && queuedCount > 0) {
            showToast({
              id: "shortlisted-approve",
              title:
                approved.length === 1 && !ticked
                  ? `Approved & applying to ${view.job?.title ?? "the job"}`
                  : `Approved & applying to ${plural(queuedCount, "job")}`,
              description: "Follow progress in Applications.",
              tone: "success",
            });
          } else if (queueApply) {
            showToast({
              id: "shortlisted-approve",
              title:
                approved.length === 1 && !ticked
                  ? `Approved ${view.job?.title ?? "the resume"}, but Apply skipped it`
                  : `Approved ${plural(approved.length, "resume")}, but Apply skipped them`,
              description: "Check the notice above or retry from Approved.",
              tone: "warning",
            });
          } else {
            showToast({
              id: "shortlisted-approve",
              title:
                approved.length === 1 && !ticked
                  ? `Approved ${view.job?.title ?? "the resume"}`
                  : `Approved ${plural(approved.length, "resume")}`,
              description:
                skippedAggressive > 0
                  ? `${plural(skippedAggressive, "Aggressive resume")} stayed in To review for individual review.`
                  : approved.length === 1 && !ticked
                    ? "It stays open here and moves to Approved when you open the next job (J)."
                    : "They wait in Approved. Apply works from either tab.",
              tone: "success",
            });
          }
        }
      }
    },
    [showToast],
  );

  const approveAndApply = useCallback(
    () => approve({ queueApply: true }),
    [approve],
  );

  // Jobs this screen just sent to Apply: if Apply fails one before it is
  // sent, the "Applying to…" toast is replaced by the failure, naming the
  // job, wherever the person is in the app.
  const applyWatch = useRef(new Set<number>());
  // What the Apply toast says now. A toast left under a newer one keeps its
  // time and shows again, so "Applying to…" or "will retry automatically"
  // must leave once it is no longer true (offline, Stop, picked up again).
  const applyNotice = useRef<"applying" | "offline" | "ai_access" | null>(
    null,
  );
  // Jobs announced as waiting for AI access, watched until the wait ends.
  const announcedPause = useRef(new Set<number>());
  const showOfflineWait = useCallback(() => {
    const waiting = [...applyWatch.current].filter(
      (id) => !announcedPause.current.has(id),
    ).length;
    if (!waiting) {
      applyNotice.current = null;
      dismissToast("shortlisted-apply");
      return;
    }
    applyNotice.current = "offline";
    showToast({
      id: "shortlisted-apply",
      title: `${plural(waiting, "application")} waiting for a connection`,
      description: "Apply continues when you reconnect.",
      tone: "warning",
    });
  }, [dismissToast, showToast]);
  useEffect(() => {
    const offline = () => {
      if (applyNotice.current === "applying") showOfflineWait();
    };
    const online = () => {
      if (applyNotice.current !== "offline") return;
      applyNotice.current = null;
      dismissToast("shortlisted-apply");
    };
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      if (applyNotice.current === "offline") dismissToast("shortlisted-apply");
    };
  }, [dismissToast, showOfflineWait]);
  useEffect(() => {
    // Absent where only resumes are bridged (some screen tests).
    const jobFinder = (window.nestor as Partial<typeof window.nestor>)
      .jobFinder;
    if (!jobFinder) return undefined;
    return jobFinder.onApplicationsChange((change) => {
      const watched = [...applyWatch.current].filter(
        (id) => change.ids === null || change.ids.includes(id),
      );
      if (watched.length === 0) return;
      const requests = [];
      // The read bridge takes at most 200 ids. A filtered Apply spans pages.
      for (let start = 0; start < watched.length; start += 200)
        requests.push(
          jobFinder.applicationsForJobs({
            jobIds: watched.slice(start, start + 200),
          }),
        );
      void Promise.all(requests)
        .then((pages) => pages.flat())
        .then((rows) => {
          const announced = announcedPause.current;
          const before = applyWatch.current.size;
          let waitEnded = false;
          for (const row of rows) {
            const { lane, reason } = row.status;
            const waiting = aiAccessStep(reason) !== null;
            if (waiting && announced.has(row.jobId)) continue;
            if (announced.delete(row.jobId)) waitEnded = true;
            // Still Apply's to pick up or carry on: waiting for its turn, its
            // resume or AI access, or being filled in.
            const resumable =
              lane === "working" &&
              reason !== "sending" &&
              reason !== "checking_send" &&
              reason !== "email_code";
            if (!resumable) applyWatch.current.delete(row.jobId);
          }
          // A lost reply after Send needs a check, never an automatic retry.
          // Retire the old notice as soon as work leaves the resumable queue.
          if (before !== applyWatch.current.size) {
            if (applyNotice.current === "offline") showOfflineWait();
            else if (applyNotice.current === "applying" && !applyWatch.current.size) {
              applyNotice.current = null;
              dismissToast("shortlisted-apply");
            }
          }
          // Stopped, or picked up again: "Apply will retry automatically"
          // no longer holds, and must not show again from under a newer
          // toast ("Stop requested.").
          if (waitEnded && applyNotice.current === "ai_access") {
            applyNotice.current = null;
            dismissToast("shortlisted-apply");
          }
          const news = rows.filter((row) => !announced.has(row.jobId));
          const paused = news.filter(
            (row) => aiAccessStep(row.status.reason) !== null,
          );
          const couldNotApply = news.filter(
            ({ status }) =>
              status.reason === "failed" || status.reason === "checked_not_sent",
          );
          const failed = [...paused, ...couldNotApply];
          const first = couldNotApply[0];
          if (!failed.length) return;
          if (paused.length) {
            for (const row of paused) announced.add(row.jobId);
            applyNotice.current = "ai_access";
            showToast({
              id: "shortlisted-apply",
              title: `${plural(paused.length, "application")} waiting for AI access`,
              description:
                paused.length === failed.length
                  ? "Apply will retry automatically. Open Applications to check access or stop Apply."
                  : `Apply will retry these automatically. Review ${plural(failed.length - paused.length, "other failure")} in Applications.`,
              tone: "warning",
            });
            return;
          }
          if (!first) return;
          applyNotice.current = null;
          showToast({
            id: "shortlisted-apply",
            title:
              failed.length === 1
                ? `Couldn’t apply to ${first.title}${first.company ? ` at ${first.company}` : ""}`
                : `Couldn’t apply to ${plural(failed.length, "job")}`,
            description:
              failed.length === 1
                ? `${applyFailureLine(first.error)} It’s marked in Shortlisted, with Try again.`
                : "Nothing was sent. They’re marked in Shortlisted, with Try again.",
            tone: "warning",
            duration: 15_000,
          });
        })
        .catch(() => undefined);
    });
  }, [dismissToast, showOfflineWait, showToast]);

  /**
   * Applies the ticked jobs or open job, or makes a bulk choice across
   * the matching tab or the loaded page.
   */
  const apply = useCallback(
    async (
      scope: "open" | "selected" | "all" | "page" = "open",
      options: {
        skipEmployersWithOpenNeedsYou?: boolean;
        namedJobId?: number;
      } = {},
    ) => {
      const { activeId, view, tab } = latest.current;
      if (latest.current.busy !== null) return;
      if (scope === "open" && showsAnotherJob(latest.current)) return;
      const input: JobSelectionInput | null =
        scope === "all"
          ? options.namedJobId !== undefined
            ? { ids: [options.namedJobId] }
            : { filter: latest.current.filter, except: [] }
          : scope === "page"
            ? {
                ids: latest.current.list.rows
                  .filter((row) => row.canApplyInBulk)
                  .map((row) => row.id),
              }
            : target(scope === "selected");
      if (!input || ("ids" in input && input.ids.length === 0)) return;
      if (waitsForText(input, scope === "all")) return;
      // Ticked rows apply with bulk rules even when only one is ticked, the
      // same rules their count shows; the open job's Apply is the per-job path.
      const bulk =
        scope !== "open" || !("ids" in input) || input.ids.length > 1;
      setApplySkips([]);
      setApplyEmployerNotices([]);
      setBusy("apply");
      try {
        await view.flush(input);
        const result = await window.nestor.jobFinder.applyJobs({
          selection: input,
          ...(bulk ? { bulk: true } : {}),
          ...(options.skipEmployersWithOpenNeedsYou
            ? { skipEmployersWithOpenNeedsYou: true }
            : {}),
        });
        const source = latest.current.tabs[tab];
        if (result.queued > 0) {
          if (scope !== "open") source.setSelection(NO_SELECTION);
          else if (activeId !== null) source.exclude(activeId);
        }
        setApplySkips(result.skipped);
        setApplyEmployerNotices(result.employerNeedsYouNotices ?? []);
        for (const id of result.queuedJobIds) applyWatch.current.add(id);
        const employerNoticeText =
          result.employerNeedsYouNotices &&
          result.employerNeedsYouNotices.length > 0
            ? `${result.employerNeedsYouNotices.map((notice) => `${notice.company} (${notice.openTaskCount} open)`).join(", ")} already have unresolved Needs you items.`
            : null;
        // Queued while offline, it waits for a connection rather than applying.
        const offlineNow = result.queued > 0 && navigator.onLine === false;
        applyNotice.current =
          result.queued > 0 ? (offlineNow ? "offline" : "applying") : null;
        showToast({
          id: "shortlisted-apply",
          title:
            result.queued > 0
              ? offlineNow
                ? `${plural(result.queued, "application")} waiting for a connection`
                : `Applying to ${plural(result.queued, "job")}`
              : "No applications queued",
          description:
            employerNoticeText ??
            (result.skipped.length > 0
              ? "See the jobs that weren’t queued in Shortlisted."
              : result.queued > 0
                ? offlineNow
                  ? "Apply continues when you reconnect."
                  : "Follow progress in Applications."
                : "No jobs match this selection now."),
          tone:
            result.queued === 0 || employerNoticeText || offlineNow
              ? "warning"
              : "neutral",
        });
        // Keep Apply pending until the application replaces it in the pane.
        if (result.queued > 0) await source.list.refresh();
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        setBusy(null);
      }
    },
    [showToast, target],
  );

  /** Sends the ticked jobs, or the open one, back to Find jobs, with Undo. */
  const moveBack = useCallback(
    async (selected = false) => {
      const input = target(selected);
      if (!input || latest.current.busy !== null) return;
      const { view, tab } = latest.current;
      const source = latest.current.tabs[tab];
      const gone = (id: number) =>
        "ids" in input
          ? input.ids.includes(id)
          : !(input.except ?? []).includes(id);
      setBusy("move");
      try {
        await view.flush(input);
        if (latest.current.tabs[tab].key === source.key) {
          source.list.removeRows(gone);
          if (selected) source.setSelection(NO_SELECTION);
        }
        const result = await window.nestor.jobs.run("move_jobs", {
          selection: input,
          to: "found",
        });
        const { moveId } = result;
        // The rows left at once; if the store moved none, show what it holds.
        if (result.moved === 0) void source.list.refresh();
        showToast({
          id: "shortlisted-move",
          title: `Moved ${plural(result.moved, "job")} back to Find jobs`,
          tone: "success",
          ...(moveId !== null
            ? {
                action: {
                  label: "Undo",
                  onClick: () =>
                    void window.nestor.jobs.run("undo_move", { moveId }),
                },
              }
            : {}),
        });
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
        void source.list.refresh();
      } finally {
        setBusy(null);
      }
    },
    [showToast, target],
  );

  /**
   * Writes the ticked jobs' resumes again with the current system, at each
   * job's own level: written drafts and plain failures. Rewriting replaces the
   * draft, so an approval on it is cleared and Aggressive drafts need approving
   * again. Posting-check failures keep their own Recheck action.
   */
  async function rewriteSelected() {
    if (busy !== null) return;
    setBusy("rewrite");
    try {
      const { started, errors } = await runBulkRewriteSelected({
        selection,
        rows: list.rows,
        filter,
        sort,
        isPlainFailure: (row) => retryGroup(row) === "failures",
      });
      setSelection((current) =>
        current === selection ? NO_SELECTION : current,
      );
      showToast({
        title: started
          ? `Writing ${plural(started, "resume")} again`
          : "No resumes restarted",
        ...(errors.length
          ? {
              tone: "warning",
              description: `${errors.length} couldn’t restart. ${errors[0]}`,
            }
          : {}),
      });
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
      void list.refresh();
    }
  }

  async function retryResumes(
    group: RetryGroup,
    options?: { scope?: RecheckScope },
  ) {
    if (busy !== null) return;
    const scope = options?.scope ?? "all";
    setBusy(group);
    const requests = new Map<number, string>();
    const errors: string[] = [];
    try {
      // Resolve all pages before changing any rows. Explicit ticks are local,
      // while Select all spans the filter with the unchecked jobs removed.
      const collect = (rows: readonly ShortlistedRow[]) => {
        for (const row of rows) {
          if (selecting && !isSelected(selection, row.id)) continue;
          if (retryGroup(row) !== group || !row.resume?.failedAt) continue;
          if (group === "postings") {
            if (scope === "unverified" && !isUnverifiedPostingRetry(row))
              continue;
            if (scope === "settled" && !isSettledPostingRetry(row)) continue;
          }
          requests.set(row.id, row.resume.failedAt);
        }
      };
      if (selecting && !selection.all) collect(list.rows);
      else {
        let cursor: string | null = null;
        do {
          const page: ShortlistedPage = await window.nestor.resumes.run(
            "list_shortlisted",
            {
              ...filter,
              sort,
              cursor,
              limit: 200,
            },
          );
          collect(page.rows);
          cursor = page.nextCursor;
        } while (cursor !== null);
      }
      for (const [jobId, expectedFailedAt] of requests) {
        try {
          await window.nestor.resumes.run("rewrite_resume", {
            jobId,
            expectedFailedAt,
          });
        } catch (error) {
          errors.push(describeError(error));
        }
      }
      if (selecting)
        setSelection((current) =>
          current === selection ? NO_SELECTION : current,
        );
      const started = requests.size - errors.length;
      showToast({
        title: started
          ? `${group === "postings" ? "Rechecking" : "Retrying"} ${plural(started, "job")}`
          : "No jobs restarted",
        ...(errors.length
          ? {
              tone: "warning",
              description: `${errors.length} couldn’t restart. ${errors[0]}`,
            }
          : {}),
      });
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
      void list.refresh();
    }
  }

  useListKeys({
    rows: list.rows,
    activeId,
    setActiveId,
    toggle: (id, shiftKey) =>
      setSelection((current) =>
        toggleSelection(current, id, shiftKey, list.rows),
      ),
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
  });
  // Cmd/Ctrl+Enter approves, queues Apply, and opens the next one, even while
  // editing the resume: the edit is saved first. Nothing else a person types
  // here is (a cover letter, a note, a search), so there the keys do nothing.
  useEffectWhileKeptRouteShown(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
      if (latest.current.tab !== "shortlisted") return;
      const { target } = event;
      if (
        target instanceof HTMLElement &&
        (target.closest(ASSISTANT_PANEL) ||
          target.closest("[data-rewrite-note-form]") ||
          target.closest("[data-inline-diff-editor]") ||
          (isEditableShortcutTarget(target) &&
            target.dataset.resumeEditorTarget === undefined))
      )
        return;
      // A menu or dialog that is open has the keys to itself.
      if (hasOpenJobFinderOverlays()) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      // Only for a resume in view: a narrow window can show the list alone.
      if (
        !document
          .querySelector(`[data-resume-job-id="${latest.current.activeId}"]`)
          ?.checkVisibility()
      )
        return;
      event.preventDefault();
      void approveAndApply();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [approveAndApply]);

  const openRow = useCallback(
    (id: number) => {
      // Pressing the open row again only brings a stacked sheet back: the
      // resume stays mounted at the person's own scroll position.
      if (id !== activeIdRef.current) setActiveId(id);
      sheet.openIfStacked();
    },
    [setActiveId, sheet.openIfStacked],
  );
  const toggle = useCallback(
    (id: number, shiftKey: boolean) =>
      setSelection((current) =>
        toggleSelection(current, id, shiftKey, latest.current.list.rows),
      ),
    [setSelection],
  );
  const listDetailState = useMemo(
    () => ({
      stage: tab,
      text,
      selectedIds: [...selection.ids],
      all: selection.all,
    }),
    [tab, text, selection.ids, selection.all],
  );
  const { toReview, withApply } = shortlistTabCounts(list.counts);
  const approved = list.counts.resume;
  const findJobs = {
    label: "Find jobs",
    onClick: () => void navigate("/job-finder/discovery"),
  };

  // Approval, restore, retry and Apply can all move the last match. Only
  // clear a filter that actually contained rows before the change. A new
  // search or a link with no matches must keep the scope the person chose.
  const listKey = JSON.stringify(filter);
  const populatedFilter = useRef<string | null>(null);
  useEffect(() => {
    if (!filtered || list.loading) {
      populatedFilter.current = null;
      return;
    }
    if (list.error) return;
    if (list.rows.length > 0) {
      populatedFilter.current = listKey;
    } else if (list.nextCursor === null && populatedFilter.current === listKey) {
      populatedFilter.current = null;
      setShortlistStatus(undefined);
      setText("");
      setSelection(NO_SELECTION);
      setSheetOpen(false);
    }
  }, [filtered, listKey, list.loading, list.error, list.rows.length, list.nextCursor, setSheetOpen]);

  // The tab says some jobs are here but the list came back empty: the list
  // or the count is a moment behind (an approval just moved a job). Read
  // once more before saying "nothing here", instead of showing "No approved
  // resumes yet" under "Approved 2".
  const disagree =
    !list.loading &&
    !filtered &&
    list.rows.length === 0 &&
    list.nextCursor === null &&
    list.counts[tab] > 0;
  const rechecked = useRef<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  useEffect(() => {
    if (!disagree || rechecked.current === listKey) return;
    rechecked.current = listKey;
    setRechecking(true);
    void latest.current.list.refresh().finally(() => setRechecking(false));
  }, [disagree, listKey]);
  // This tab holds no job at all (not a filter's empty result, not a read
  // still under way): the list's empty state is the whole screen.
  const nothingInTab =
    !filtered &&
    !rechecking &&
    !disagree &&
    activeId === null &&
    besideList(list) === "empty";

  const jobsText = (count: number, capped = false) =>
    `${count.toLocaleString()}${capped ? "+" : ""} ${count === 1 ? "job" : "jobs"}`;
  // Status totals cover all matching pages. The picker also includes statuses
  // outside the current selection so a person can switch between them.
  const appliesBy = (
    status: "applying" | "checking_receipt" | "ready" | "needs_you" | "uncertain" | "stopped" | "not_sent",
  ) => {
    if (shortlistStatus && shortlistStatus !== status) return 0;
    return list.statusCounts?.[status] ?? 0;
  };
  const applyingLabel = (() => {
    const parts = [
      appliesBy("applying") > 0
        ? `Applying to ${jobsText(appliesBy("applying"))}`
        : null,
      appliesBy("checking_receipt") > 0
        ? `Checking delivery for ${jobsText(appliesBy("checking_receipt"))}`
        : null,
      appliesBy("needs_you") > 0
        ? `${appliesBy("needs_you").toLocaleString()} waiting on you`
        : null,
      appliesBy("ready") > 0
        ? `${appliesBy("ready").toLocaleString()} ready to send`
        : null,
      appliesBy("uncertain") > 0
        ? `${appliesBy("uncertain").toLocaleString()} to check on the site`
        : null,
    ].filter(Boolean);
    return parts.join(" · ");
  })();
  const allApplying =
    selectedCount === 0 && bulkReadyTotal === 0 && applyingLabel.length > 0;
  // Name the only ready job in the hint and target it on press.
  const singleReadyJob =
    bulkReadyTotal === 1 && bulkReadyRows.length === 1
      ? bulkReadyRows[0]
      : undefined;
  const hasUnblockedSubset = blockedBulkCount > 0 && unblockedBulkTotal > 0;
  const bulkActionCount = hasUnblockedSubset
    ? unblockedBulkTotal
    : bulkReadyTotal;
  const selectedAction = sendsAutomatically ? "Apply" : "Fill";
  const selectedActionLabel = sendsAutomatically
    ? `Apply to ${applySelected.toLocaleString()} selected`
    : `Fill ${applySelected.toLocaleString()} selected for review`;
  const needsApprovalTotal =
    tab === "shortlisted" && (!shortlistStatus || shortlistStatus === "needs_approval")
      ? (list.statusCounts?.needs_approval ?? 0)
      : 0;
  const applyLabel = (() => {
    if (allApplying) return applyingLabel;
    if (bulkReadyTotal === 0) {
      if (needsApprovalTotal > 0)
        return `${needsApprovalTotal.toLocaleString()} ${needsApprovalTotal === 1 ? "needs" : "need"} approval first`;
      return sendsAutomatically
        ? "No jobs ready to apply"
        : "No forms ready to fill";
    }
    if (!sendsAutomatically)
      return `Fill ${bulkActionCount.toLocaleString()} for review`;
    if (singleReadyJob)
      return `Apply to ${singleReadyJob.company || singleReadyJob.title}`;
    if (bulkReadyTotal === 1) return "Apply to 1 ready job";
    return hasUnblockedSubset || tab === "shortlisted" || bulkReadyTotal < list.total
      ? `Apply to ${bulkActionCount.toLocaleString()} ready`
      : `Apply to all ${jobsText(bulkReadyTotal)}`;
  })();
  // The bulk Apply hover: the tab's total split into parts that add up to
  // it, then what a press does with them.
  const applyHint = (() => {
    const where = tab === "shortlisted" ? "To review" : "Approved";
    if (allApplying) {
      const stopped = appliesBy("stopped");
      const notSent = appliesBy("not_sent");
      const other = list.total - stopped - notSent - appliesBy("applying") -
        appliesBy("checking_receipt") - appliesBy("ready") - appliesBy("needs_you") - appliesBy("uncertain");
      const states = [
        applyingLabel,
        stopped && `${stopped.toLocaleString()} stopped or skipped`,
        notSent && `${notSent.toLocaleString()} marked as not sent`,
        other > 0 && `${jobsText(other)} not ready`,
      ].filter(Boolean);
      return `${jobsText(list.total, list.totalCapped)} in ${where}: ${states.join(" · ")}. Follow these jobs in Applications.`;
    }
    const approval = Math.min(
      needsApprovalTotal,
      Math.max(0, list.total - bulkReadyTotal),
    );
    const rest = Math.max(0, list.total - bulkReadyTotal - approval);
    const parts = [
      `${unblockedBulkTotal.toLocaleString()} ready to ${sendsAutomatically ? "apply" : "fill"}`,
      blockedBulkCount > 0
        ? `${blockedBulkCount.toLocaleString()} blocked by Needs you`
        : null,
      approval > 0 ? `${approval.toLocaleString()} awaiting approval` : null,
      rest > 0
        ? `${rest.toLocaleString()} writing, failed, or not ready yet`
        : null,
    ].filter(Boolean);
    const unverifiedNote =
      unverifiedPostings > 0
        ? ` ${plural(unverifiedPostings, "posting")} here ${unverifiedPostings === 1 ? "is" : "are"} still unverified.`
        : "";
    const breakdown = `${list.total.toLocaleString()}${list.totalCapped ? "+" : ""} in ${where}: ${parts.join(" · ")}.${unverifiedNote}`;
    if (bulkReadyTotal === 0)
      return approval > 0
        ? `${breakdown} Approve each Aggressive draft first.`
        : breakdown;
    if (singleReadyJob) {
      const role = `${singleReadyJob.title}${singleReadyJob.company ? ` at ${singleReadyJob.company}` : ""}`;
      return sendsAutomatically
        ? `${breakdown} Apply to ${role}${tab === "shortlisted" ? " (ready to apply without separate approval)" : ""}`
        : `${breakdown} Fill the form for ${role}. You review it and press Send.`;
    }
    if (hasUnblockedSubset)
      return sendsAutomatically
        ? `${breakdown} Apply sends the ${unblockedBulkTotal.toLocaleString()} ready now and skips employers with open Needs you items.`
        : `${breakdown} Fill the ${unblockedBulkTotal.toLocaleString()} ready now for your review and skip employers with open Needs you items. You press Send.`;
    if (blockedBulkCount > 0)
      return sendsAutomatically
        ? `${breakdown} Apply sends all ${bulkReadyTotal.toLocaleString()} ready, including the ${blockedBulkCount.toLocaleString()} at employers with open Needs you items.`
        : `${breakdown} Fill all ${bulkReadyTotal.toLocaleString()} for your review, including the ${blockedBulkCount.toLocaleString()} at employers with open Needs you items. You press Send.`;
    return sendsAutomatically
      ? breakdown
      : `${breakdown} You review each form and press Send.`;
  })();
  // Keep eligibility matched to `view.job` (not `activeId`) so the note strip
  // stays synchronized with the displayed job snapshot during switches.
  const openJob = view.job;
  const eligibility = openJob?.fit?.eligibility;
  // A posting check's verdict supersedes the earlier fit's eligibility read,
  // the same way the row marks that fit an "Earlier score".
  const postingVerdict = displayedRow?.resume?.postingResult;
  const eligibilityNote =
    openJob?.facts.employerPageLocation?.eligibilityNote ??
    (eligibility &&
    eligibility.assessment !== "compatible" &&
    !openJob?.fitStale &&
    !postingVerdict
      ? eligibility.explanation
      : null);
  const showsOnlyReadyJob =
    !reading.sheet &&
    list.total === 1 &&
    !filtered &&
    bulkReadyTotal === 1 &&
    activeRow !== undefined &&
    canApplyToJob(activeRow) &&
    view.job?.id === activeId &&
    !activeRow.application;

  const pageDescriptionId = useId();
  const pageDescription =
    tab === "shortlisted"
      ? "Apply directly or review your resume first. Aggressive resumes require your approval before applying."
      : "Approved resumes. Apply takes them from here.";
  const pageActions =
    list.total > 0 &&
    selectedCount === 0 &&
    !showsOnlyReadyJob &&
    (!shortlistStatus || bulkReadyTotal > 0 || allApplying) ? (
      <>
        {/* One bulk Apply in the header: Shortlisted has no pages, so the
            old "Apply to this page (N)" named a page the person never saw
            (it meant the rows loaded so far). */}
        {bulkReadyTotal === 0 && !allApplying ? (
          // Nothing to press: a status, never a disabled button (K, C4).
          <HintTip
            content={
              needsApprovalTotal > 0
                ? `Review each draft and press A to approve, or ${modShortcut("Enter")} to approve and ${sendsAutomatically ? "apply" : "fill"}`
                : applyHint
            }
          >
            <span
              className="inline-flex h-8 max-w-64 items-center text-(length:--text-small) text-foreground-soft"
              data-shortlisted-apply-status
              tabIndex={0}
            >
              <span className="truncate">{applyLabel}</span>
            </span>
          </HintTip>
        ) : (
        <HintTip content={applyHint}>
        <Button
          disabled={
            busy !== null ||
            list.loading ||
            counting ||
            allApplying ||
            bulkReadyTotal === 0
          }
          onClick={() =>
            void apply(
              "all",
              singleReadyJob
                ? { namedJobId: singleReadyJob.id }
                : hasUnblockedSubset
                  ? { skipEmployersWithOpenNeedsYou: true }
                  : {},
            )
          }
          pending={busy === "apply"}
          size="toolbar"
          // In To review, the open job's own Approve & apply is the pane's
          // one filled action (C4); applying to every ready job stays an
          // outline choice there, never the loudest button on the screen.
          variant={
            bulkReadyTotal === 0 || allApplying || tab === "shortlisted"
              ? "outline"
              : "primary"
          }
        >
          <span className="max-w-64 truncate">{applyLabel}</span>
        </Button>
        </HintTip>
        )}
      </>
    ) : null;

  // Retry and Recheck act on the list (all, matching or selected jobs), so
  // they fold cleanly into the list's single top notice bar (`C3`) rather than
  // stacking a second notice box at the bottom of the list pane.
  const hasListMaintenance =
    tab === "shortlisted" &&
    !list.loading &&
    (retryCounts.failures > 0 || retryCounts.postings > 0);
  // The Retry button already counts failures. Keep the second line about
  // postings when both actions are available, even in the narrow split.
  const maintenanceScope = selecting
    ? "Selected jobs"
    : filtered ? "Matching jobs" : null;
  const postingBreakdown = settledExcludedPostings > 0
    ? `${unverifiedPostings.toLocaleString()} unverified · ${settledExcludedPostings.toLocaleString()} closed or restricted`
    : null;
  const listMaintenanceSummary = hasListMaintenance ? (
    <HintTip
      content={
        retryCounts.postings > 0
          ? [maintenanceScope, postingBreakdown].filter(Boolean).join(" · ")
          : null
      }
    >
      <span className="block text-xs font-normal text-foreground-soft tabular-nums">
        {retryCounts.postings > 0
          ? settledExcludedPostings > 0
            ? `${plural(retryCounts.postings, "posting")} to recheck`
            : plural(unverifiedPostings, "unverified posting")
          : maintenanceScope ?? `${plural(retryCounts.failures, "resume")} failed`}
      </span>
    </HintTip>
  ) : null;
  const listMaintenanceButtons = hasListMaintenance ? (
    <>
      {retryCounts.failures > 0 ? (
        <Button
          disabled={busy !== null || counting}
          onClick={() => void retryResumes("failures")}
          pending={busy === "failures"}
          size="xs"
          title="Retry failed resume writes. Posting checks are separate."
          variant="outline"
        >
          {`Retry ${plural(retryCounts.failures, "failure")}`}
        </Button>
      ) : null}
      {retryCounts.postings > 0 ? (
        unverifiedPostings > 0 && settledExcludedPostings > 0 ? (
          <>
            <Button
              className="px-1"
              disabled={busy !== null || counting}
              onClick={() => {
                if (unverifiedPostings >= 10) {
                  setRecheckConfirm({
                    scope: "unverified",
                    count: unverifiedPostings,
                    unverified: unverifiedPostings,
                    excluded: 0,
                  });
                } else {
                  void retryResumes("postings", {
                    scope: "unverified",
                  });
                }
              }}
              pending={busy === "postings"}
              size="xs"
              title="Recheck postings that couldn’t be read yet. Closed and restricted postings stay untouched."
              variant="outline"
            >
              {`Recheck ${plural(unverifiedPostings, "unverified posting")}`}
            </Button>
            <Button
              className="px-1"
              disabled={busy !== null || counting}
              onClick={() => {
                if (settledExcludedPostings > 1) {
                  setRecheckConfirm({
                    scope: "settled",
                    count: settledExcludedPostings,
                    unverified: 0,
                    excluded: settledExcludedPostings,
                  });
                } else {
                  void retryResumes("postings", { scope: "settled" });
                }
              }}
              pending={busy === "postings"}
              size="xs"
              title="Check already-closed or location/eligibility-restricted postings again."
              variant="ghost"
            >
              {`Recheck ${settledExcludedPostings.toLocaleString()} closed or restricted`}
            </Button>
          </>
        ) : (
          <Button
            disabled={busy !== null || counting}
            onClick={() => {
              const needsConfirm =
                retryCounts.postings > 1 &&
                (settledExcludedPostings > 0 || retryCounts.postings >= 10);
              if (needsConfirm) {
                setRecheckConfirm({
                  scope: "all",
                  count: retryCounts.postings,
                  unverified: unverifiedPostings,
                  excluded: settledExcludedPostings,
                });
              } else {
                void retryResumes("postings");
              }
            }}
            pending={busy === "postings"}
            size="xs"
            title={
              settledExcludedPostings > 0 && unverifiedPostings === 0
                ? "Check these closed or restricted postings again. You’ll confirm before bulk rechecking."
                : "Check these postings again and write resumes if the reader finds they are available."
            }
            variant="outline"
          >
            {`Recheck ${plural(retryCounts.postings, "posting")}`}
          </Button>
        )
      ) : null}
    </>
  ) : null;

  return (
    <LockedScreenLayout
      contentClassName="flex flex-col overflow-hidden"
      lockContentHeight
      lockStacked
      topClassName="pb-1"
      topContent={
        // A resume open as a sheet over the list (1024, or beside the
        // docked assistant) folds the page title and tabs away: the paper
        // takes their height, and "Back to the list" brings them back.
        <div
          className={cn(
            "grid gap-2",
            reading.sheet && sheet.open && activeId !== null && "hidden",
          )}
          data-page-chrome-folded={
            reading.sheet && sheet.open && activeId !== null ? "" : undefined
          }
        >
          {/* One bar: the title, the tabs, the status filter and the page's
              Apply, so the resume below keeps the height a second header
              row and its gap took. The page's sentence stays the heading's
              accessible description and its tooltip. */}
          <header
            className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
            data-page-header
            tabIndex={-1}
          >
            <h1
              aria-describedby={pageDescriptionId}
              className="shrink-0 font-display text-(length:--text-page-title-compact) font-semibold leading-none tracking-(--tracking-page-title-compact) text-(--headline-primary)"
              title={pageDescription}
            >
              Shortlisted
            </h1>
            <p className="sr-only" id={pageDescriptionId}>
              {pageDescription}
            </p>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <SegmentedControl<Tab>
                // Tabs as tall as the bar's 32px controls, so they no
                // longer set the header's height.
                className="h-8"
                label="Which shortlisted jobs"
                variant="tabs"
                onValueChange={(tab) => {
                  setSheetOpen(false);
                  setTab(tab);
                  setShortlistStatus(undefined);
                }}
                options={[
                  {
                    value: "shortlisted",
                    label: (
                      <span
                        className="flex items-center gap-1.5"
                        data-count={list.countsKnown ? toReview : undefined}
                        data-tab-count="to_review"
                      >
                        To review
                        <CountFigure
                          count={toReview}
                          known={list.countsKnown}
                          slot="shortlisted:to-review"
                        />
                        {list.countsKnown && withApply > 0 ? (
                          <span
                            className="text-xs font-normal text-foreground-muted"
                            data-shortlisted-with-apply
                          >
                            {`+${withApply.toLocaleString()} with Apply`}
                          </span>
                        ) : null}
                      </span>
                    ),
                    ariaLabel: `To review ${countText(toReview, list.countsKnown)}${
                      list.countsKnown && withApply > 0
                        ? `, plus ${withApply.toLocaleString()} Apply is handling`
                        : ""
                    }`,
                  },
                  {
                    value: "resume",
                    label: (
                      <span
                        className="flex items-center gap-1.5"
                        data-count={list.countsKnown ? approved : undefined}
                        data-tab-count="approved"
                      >
                        Approved
                        <CountFigure
                          count={approved}
                          known={list.countsKnown}
                          slot="shortlisted:approved"
                        />
                      </span>
                    ),
                    ariaLabel: `Approved ${countText(approved, list.countsKnown)}`,
                  },
                ]}
                value={tab}
              />
              <ShortlistStatusFilter
                counts={list.statusCounts}
                value={shortlistStatus}
                onChange={setShortlistStatus}
              />
            </div>
            {pageActions ? (
              <div
                className="ml-auto flex shrink-0 items-center gap-2"
                data-page-header-actions
              >
                {pageActions}
              </div>
            ) : null}
          </header>
        </div>
      }
    >
      <ListDetailLayout
        // Nothing in this tab at all: one empty state across the screen
        // (the list's own, with its way on), not a second empty pane beside
        // it saying "Nothing to open here yet."
        columnsClassName={
          nothingInTab
            ? "split:grid-cols-[minmax(0,1fr)]"
            : reading.columnsClassName
        }
        detailId="shortlisted-list-detail"
        rootRef={reading.ref}
        rootStyle={reading.style}
        sheet={{ open: sheet.open && activeId !== null, onClose: sheet.close }}
        sheetAlways={reading.sheet}
        sheetOverAssistant
        state={listDetailState}
        detail={
          nothingInTab ? null : (
          <div className="flex h-full min-h-0 min-w-0 flex-col">
            <div className="min-h-0 flex-1">
              <ResumePane
                application={displayedRow?.application ?? null}
                endedLabel={displayedRow ? endedLabelOf(displayedRow) : undefined}
                sendsAutomatically={sendsAutomatically}
                canApply={displayedRow ? canApplyToJob(displayedRow) : undefined}
                employerNeedsYou={displayedRow?.employerNeedsYou ?? null}
                applying={busy === "apply"}
                approving={busy === "approve"}
                approvingAndApplying={busy === "approve_apply"}
                list={rechecking ? "rows" : besideList(list)}
                listLoading={
                  list.loading ||
                  rechecking ||
                  (activeId !== null && view.job === null)
                }
                onApply={() => void apply()}
                onApprove={() => void approve()}
                onApproveAndApply={() => void approveAndApply()}
                onBack={sheet.close}
                onDisplayedJobIdChange={setDisplayedJobId}
                onFilterCompany={(company) => {
                  const trimmed = company.trim();
                  if (trimmed) setCompanyFilter(trimmed);
                }}
                onMoveBack={() => void moveBack()}
                bulkActive={selectedCount > 0}
                eligibilityNote={eligibilityNote}
                view={view}
              />
            </div>
          </div>
          )
        }
        list={
          <div className="flex h-full min-h-0 min-w-0 flex-col">
            {/* The shared row title wraps up to two lines without reserving
                a blank second line on 1-line titles; variableRowHeight packs
                rows tightly with 0px gap across every width. */}
            <div className="min-h-0 flex-1">
              <ListPane<ShortlistedRow>
            activeId={visualActiveId}
            bulkActions={
              <>
                {tab === "shortlisted" &&
                (notReadyToApprove > 0 || aggressiveSelected > 0) ? (
                  // Why Approve counts fewer than are ticked, or is off.
                  <span className="hidden truncate text-(length:--text-small) text-foreground-soft @2xl/listbar:inline">
                    {[
                      notReadyToApprove > 0
                        ? `${plural(notReadyToApprove, "resume")} not ready`
                        : null,
                      aggressiveSelected > 0
                        ? `${aggressiveSelected.toLocaleString()} Aggressive ${aggressiveSelected === 1 ? "needs" : "need"} individual review`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                ) : null}
                <Button
                  aria-label={
                    tab !== "shortlisted"
                      ? selectedActionLabel
                      : notReadyToApprove > 0 || aggressiveSelected > 0
                        ? `Approve ${readySelected.toLocaleString()} of ${selectedText} selected`
                        : `Approve ${selectedText} selected`
                  }
                  disabled={
                    busy !== null ||
                    counting ||
                    (tab === "shortlisted" ? readySelected : applySelected) ===
                      0
                  }
                  onClick={() =>
                    void (tab === "shortlisted"
                      ? approve({ selected: true })
                      : apply("selected"))
                  }
                  pending={
                    tab === "shortlisted"
                      ? busy === "approve"
                      : busy === "approve" ||
                        busy === "approve_apply" ||
                        busy === "apply"
                  }
                  size="toolbar"
                  title={
                    tab !== "shortlisted" && !counting
                      ? selectedApplyTitle(selectedCount, applySelected)
                      : undefined
                  }
                >
                  {`${tab === "shortlisted" ? "Approve" : selectedAction} ${
                    counting
                      ? ""
                      : (tab === "shortlisted"
                          ? readySelected
                          : applySelected
                        ).toLocaleString()
                  }`.trim()}
                </Button>
                <ShortlistedBulkConfirmActions
                  aggressiveSelected={aggressiveSelected}
                  busy={busy}
                  counting={counting}
                  onConfirmApproveAll={() =>
                    void approve({ selected: true, includeAggressive: true })
                  }
                  onConfirmRewrite={() => void rewriteSelected()}
                  readySelected={readySelected}
                  rewritableSelected={rewritableSelected}
                  tab={tab}
                />
                {tab === "shortlisted" ? (
                  // A written resume can be applied with as it is: approval
                  // is the person's marker, never a step before Apply.
                  <Button
                    aria-label={selectedActionLabel}
                    disabled={busy !== null || counting || applySelected === 0}
                    onClick={() => void apply("selected")}
                    pending={busy === "apply"}
                    size="toolbar"
                    title={
                      counting
                        ? undefined
                        : selectedApplyTitle(selectedCount, applySelected)
                    }
                    variant="outline"
                  >
                    {`${selectedAction} ${counting ? "" : applySelected.toLocaleString()}`.trim()}
                  </Button>
                ) : null}
                <Button
                  aria-label={`Move back ${selectedText} selected`}
                  disabled={busy !== null || counting}
                  onClick={() => void moveBack(true)}
                  size="toolbar"
                  title={`Move back ${selectedText} to Find jobs`}
                  variant="outline"
                >
                  {/* In words at every width: a narrow reading list gives
                      its verbs a row of their own. */}
                  {`Move back ${counting ? "" : selectedText}`.trim()}
                </Button>
              </>
            }
            endNote={
              filtered
                ? null
                : tab === "shortlisted"
                  ? "Jobs you shortlist next appear here."
                  : sendsAutomatically
                    ? "Approved resumes wait here until Apply sends them."
                    : "Approved resumes wait here until Apply fills them in for your review."
            }
            empty={
              filtered ? (
                <ListEmpty
                  action={{ label: "Clear filter", onClick: () => {
                    setText("");
                    setCompanyFilter(null);
                    setShortlistStatus(undefined);
                  } }}
                  detail={
                    list.counts[tab] > 0
                      ? `${jobsText(list.counts[tab])} in ${tab === "shortlisted" ? "To review" : "Approved"} don't match it.`
                      : null
                  }
                  title={
                    companyFilter
                      ? `No shortlisted jobs at ${companyFilter}`
                      : text
                        ? `No job matches “${text.trim()}”`
                        : "No jobs match this status"
                  }
                />
              ) : tab === "shortlisted" ? (
                <ListEmpty
                  action={
                    approved > 0
                      ? {
                          label: `See ${plural(approved, "approved job")}`,
                          onClick: () => setTab("resume"),
                        }
                      : {
                          label: "Review strong matches",
                          onClick: () => void navigate("/job-finder/discovery"),
                        }
                  }
                  detail="Shortlist jobs in Find jobs to review them here."
                  title="Nothing to review"
                />
              ) : (
                <ListEmpty
                  action={
                    toReview > 0
                      ? {
                          label: `Review ${plural(toReview, "resume")}`,
                          onClick: () => setTab("shortlisted"),
                        }
                      : findJobs
                  }
                  detail="Approve a resume in To review and it waits here for Apply."
                  title="No approved resumes yet"
                />
              )
            }
            fillStacked
            hasMore={list.nextCursor !== null}
            label={
              tab === "shortlisted" ? "Resumes to review" : "Approved resumes"
            }
            loading={list.loading}
            error={list.error}
            onRetry={() => void list.refresh()}
            pending={rechecking}
            counting={counting}
            onLoadMore={() => void list.loadMore()}
            onSelectionChange={setSelection}
            renderRow={(row, state) => (
              <ShortlistedListRow
                {...state}
                approvedSettled={settledHere?.row.id === row.id}
                pinnedLink={pinnedLink && row.id === linkedId}
                onActivate={openRow}
                onDemand={Boolean(list.statusCounts?.on_demand)}
                onToggle={toggle}
                row={row}
                sheetMode={reading.sheet}
              />
            )}
            rows={list.rows}
            selectedCount={selectedCount}
            selection={selection}
            toolbar={
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                {companyFilter ? (
                  <div
                    className="flex w-full min-w-0 items-center gap-2 text-(length:--text-small)"
                    data-company-filter-bar
                  >
                    <span className="min-w-0 flex-1 truncate">
                      Employer:{" "}
                      <strong className="font-medium text-foreground">
                        {companyFilter}
                      </strong>
                    </span>
                    <Button
                      aria-label={`Clear employer filter ${companyFilter}`}
                      onClick={() => setCompanyFilter(null)}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      <X aria-hidden="true" />
                      All employers
                    </Button>
                  </div>
                ) : null}
                <Input
                  aria-label="Find a shortlisted job"
                  className="h-8 min-w-28 flex-1"
                  data-list-search
                  id={FILTER_ID}
                  onChange={(event) => setText(event.target.value)}
                  placeholder="Find a job  /"
                  type="search"
                  value={text}
                />
                <select
                  aria-label="Sort shortlisted jobs"
                  className="h-8 shrink-0 rounded-(--radius-button) border border-(--field-border) bg-transparent px-2 text-xs text-foreground"
                  onChange={(event) => {
                    setLinkedRow(null);
                    setSort(
                      event.target.value === "recent" ? "recent" : "best_fit",
                    );
                  }}
                  value={sort}
                >
                  <option value="best_fit">Best fit</option>
                  <option value="recent">Recent</option>
                </select>
              </div>
            }
            notice={
              overLimit.length > 0 ||
              employerBlockerKey !== null ||
              hasListMaintenance ||
              applyEmployerNotices.length > 0 ||
              applySkips.length > 0 ? (
                /* The list's own notices sit at the head of the list they are
                   about (bulk Apply, the batch), cleanly outside [data-list-toolbar]
                   and not over the whole split so they never take height from the paper. */
                <div
                  className="grid min-w-0 gap-2 empty:hidden"
                  data-shortlisted-list-notices
                >
                  {/* Calm cards in ordinary ink with one amber dot: a yellow
                      block here outshouted the resume beside it. */}
                  {overLimit.length > 0 ? (
                    <p
                      className="flex max-h-20 items-start gap-1.5 overflow-y-auto text-xs leading-4 text-foreground-soft"
                      role="status"
                    >
                      <span
                        aria-hidden="true"
                        className="inline-flex h-lh shrink-0 items-center"
                      >
                        <span className="size-1.5 rounded-full bg-(--warning-text)" />
                      </span>
                      <span className="min-w-0">
                        Weekly employer limits for this batch.{" "}
                        {overLimit
                          .map(({ company, count, remaining }) =>
                            `${company} has ${plural(remaining, "slot")} left for ${plural(count, "selected job")}`,
                          )
                          .join(". ")}.
                      </span>
                    </p>
                  ) : null}
                  {employerBlockerKey !== null &&
                  dismissedBlockerKey !== employerBlockerKey ? (
                    <div
                      className="grid min-w-0 gap-1 rounded-(--radius-field) border border-(--surface-panel-border) bg-secondary/40 p-2 text-xs leading-4 text-foreground-soft"
                      data-shortlisted-employer-blockers
                      data-shortlisted-list-maintenance={
                        hasListMaintenance ? "" : undefined
                      }
                      role="status"
                    >
                      <div className="flex min-w-0 items-center justify-between gap-1">
                        <p className="flex min-w-0 flex-1 items-start gap-1 text-(length:--text-small) font-medium leading-5 text-foreground tabular-nums">
                          <span aria-hidden="true" className="inline-flex h-lh shrink-0 items-center">
                            <span className="size-1.5 rounded-full bg-(--warning-text)" />
                          </span>
                          <span className="min-w-0 wrap-break-word">
                            {`${blockedBulkCount.toLocaleString()} blocked by Needs you`}
                            {listMaintenanceSummary}
                          </span>
                        </p>
                        <Button
                          aria-label="Dismiss employer Needs you notice"
                          className="shrink-0"
                          onClick={() => {
                            pendingBlockerFocusRef.current = "show";
                            setDismissedBlockerKey(employerBlockerKey);
                          }}
                          ref={dismissBlockersButtonRef}
                          size="icon-xs"
                          type="button"
                          variant="ghost"
                        >
                          <X aria-hidden="true" />
                        </Button>
                      </div>
                      {employerBlockers.length > 0 || listMaintenanceButtons ? (
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          {employerBlockers.length > 0 ? (
                            <Button
                              aria-expanded={blockersExpanded}
                              className="shrink-0 whitespace-nowrap"
                              onClick={() => setBlockersExpanded((open) => !open)}
                              size="xs"
                              title={employerBlockers.map((blocker) => blocker.company).join(", ")}
                              type="button"
                              variant="outline"
                            >
                              {blockersExpanded
                                ? "Hide employers"
                                : employerBlockers.length === 1
                                  ? "Show employer"
                                  : `Show ${employerBlockers.length.toLocaleString()} employers`}
                            </Button>
                          ) : null}
                          {listMaintenanceButtons}
                        </div>
                      ) : null}
                      {/* Show individual employers only on request. */}
                      <div className={blockersExpanded ? "grid min-w-0" : "hidden"}>
                        {(blockersExpanded ? employerBlockers : []).map((blocker) => {
                          const detail = `${blocker.company} (${blocker.openTaskCount} open · ${blocker.waitingApplicationCount} ${blocker.waitingApplicationCount === 1 ? "app" : "apps"})`;
                          return (
                            <button
                              key={blocker.employerKey}
                              aria-label={detail}
                              className="group/blocker flex min-h-6 w-full min-w-0 items-center gap-1.5 pl-3 text-left"
                              onClick={() => void navigate(`/job-finder/actions?employer=${encodeURIComponent(blocker.company)}`)}
                              title={detail}
                              type="button"
                            >
                              <span className="min-w-0 truncate underline decoration-current/40 underline-offset-2 group-hover/blocker:text-foreground group-hover/blocker:decoration-current">
                                {blocker.company}
                              </span>
                              <span className="shrink-0 whitespace-nowrap tabular-nums text-foreground-muted">
                                {`(${blocker.openTaskCount.toLocaleString()} open)`}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : hasListMaintenance || employerBlockerKey !== null ? (
                    <div
                      className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-foreground-soft"
                      data-shortlisted-employer-blockers-collapsed={
                        employerBlockerKey !== null ? "" : undefined
                      }
                      data-shortlisted-list-maintenance={
                        hasListMaintenance ? "" : undefined
                      }
                    >
                      {listMaintenanceSummary}
                      {listMaintenanceButtons}
                      {employerBlockerKey !== null ? (
                        <Button
                          aria-label={`Show blocked ${employerBlockers.length === 1 ? "employer" : "employers"} (${blockedBulkCount.toLocaleString()})`}
                          className="w-auto min-w-0 max-w-full whitespace-nowrap"
                          onClick={() => {
                            pendingBlockerFocusRef.current = "dismiss";
                            setDismissedBlockerKey(null);
                          }}
                          ref={showBlockersButtonRef}
                          size="xs"
                          type="button"
                          variant="ghost"
                        >
                          <span className="truncate">
                            {`Show blocked ${employerBlockers.length === 1 ? "employer" : "employers"} (${blockedBulkCount.toLocaleString()})`}
                          </span>
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {applyEmployerNotices.length > 0 ? (
                    <div
                      className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-(--radius-field) border border-(--surface-panel-border) py-1.5 pr-1 pl-2.5 text-xs leading-4 text-foreground-soft"
                      data-shortlisted-apply-employer-notices
                      role="status"
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                        <span>
                          Queued sibling roles for employers with open Needs you items:
                        </span>
                        {applyEmployerNotices.map((notice) => (
                          <button
                            key={notice.employerKey}
                            className="inline-flex min-h-6 max-w-full items-center py-0.5 text-left font-medium text-foreground underline decoration-current/50 underline-offset-2 hover:decoration-current"
                            onClick={() =>
                              void navigate(
                                `/job-finder/actions?employer=${encodeURIComponent(notice.company)}`,
                              )
                            }
                            type="button"
                          >
                            {`${notice.company} (${notice.openTaskCount} open)`}
                          </button>
                        ))}
                      </div>
                      <Button
                        onClick={() => setApplyEmployerNotices([])}
                        size="xs"
                        variant="ghost"
                      >
                        Dismiss
                      </Button>
                    </div>
                  ) : null}
                  {applySkips.length > 0 ? (
                    <div className="flex min-w-0 items-start justify-between gap-2 text-xs">
                      <details className="min-w-0 flex-1">
                        <summary className="w-fit cursor-pointer text-foreground">
                          {`${jobsText(applySkips.length)} ${applySkips.length === 1 ? "wasn’t" : "weren’t"} queued`}
                        </summary>
                        <ul className="mt-1 grid max-h-36 gap-2 overflow-auto pl-4">
                          {applySkips.map((job) => (
                            <li key={job.jobId}>
                              <strong>
                                {job.title ?? `Job #${job.jobId}`}
                                {job.company ? ` at ${job.company}` : ""}
                              </strong>
                              <p className="text-foreground-muted">
                                {skippedApplyReason(job)}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </details>
                      <Button
                        aria-label="Dismiss skipped jobs notice"
                        onClick={() => setApplySkips([])}
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : undefined
            }
            total={matching}
            totalCapped={totalCapped}
            variableRowHeight
            windowed
          />
            </div>
          </div>
        }
      />
      <Dialog
        description={
          recheckConfirm
            ? recheckConfirm.excluded > 0
              ? `${plural(recheckConfirm.excluded, "posting")} already checked as closed, location-restricted, or ineligible. Rechecking opens each posting and uses AI calls.`
              : `Rechecking ${plural(recheckConfirm.count, "unverified posting")} opens each posting and uses AI calls.`
            : undefined
        }
        onClose={() => setRecheckConfirm(null)}
        open={recheckConfirm !== null}
        size="sm"
        title={
          recheckConfirm
            ? `Recheck ${plural(recheckConfirm.count, "posting")}?`
            : "Recheck postings?"
        }
      >
        {recheckConfirm ? (
          <div className="grid gap-3">
            <p className="text-sm text-foreground-soft">
              {recheckConfirm.excluded > 0
                ? "Closed and location-restricted listings rarely change. Recheck them only if you updated your Profile or want to verify them again."
                : "Nestor will re-read each posting and write resumes for any that are open."}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                onClick={() => setRecheckConfirm(null)}
                size="sm"
                variant="ghost"
              >
                Cancel
              </Button>
              <Button
                onClick={() => {
                  const targetScope = recheckConfirm.scope;
                  setRecheckConfirm(null);
                  void retryResumes("postings", { scope: targetScope });
                }}
                size="sm"
                variant="primary"
              >
                {`Confirm recheck (${recheckConfirm.count.toLocaleString()})`}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </LockedScreenLayout>
  );
}

/**
 * The width the resume pane needs for a complete Letter line at the readable
 * 75%: the 612 px page, the desk's padding and edge (50), the pane's padding
 * and edge (34) and room for the desk's scrollbar (14).
 */
export const READING_DETAIL_MIN = 710;
/** The list beside it: never narrower than its rows can be read at. */
const READING_LIST_MIN = 240;
const READING_LIST_MAX = 352;
const READING_GAP = 16;

/**
 * Shortlisted's layout while resumes are read: the list narrows so the paper
 * gets the width (its own split, never the shared ratio), and where even a
 * narrowed list leaves less than the paper needs, the list takes the width
 * and the resume opens as a sheet over it. The page then shows complete
 * lines at fit width; zoom stays the person's choice.
 */
function useReadingLayout() {
  const [width, setWidth] = useState<number | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const getScroller = useCallback(
    () => root.current?.querySelector<HTMLElement>("[data-list-scroll-region]"),
    [],
  );
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
    root.current = node;
    observer.current?.disconnect();
    observer.current = null;
    if (!node) return;
    if (node.clientWidth > 0) setWidth(node.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.width ?? 0;
      if (next > 0) setWidth(next);
    });
    observer.current.observe(node);
  }, []);
  const sheet =
    width !== null &&
    width < READING_LIST_MIN + READING_GAP + READING_DETAIL_MIN;
  const list =
    width === null
      ? READING_LIST_MAX
      : Math.min(
          READING_LIST_MAX,
          Math.max(READING_LIST_MIN, width - READING_GAP - READING_DETAIL_MIN),
        );
  return {
    getScroller,
    ref,
    sheet,
    measured: width !== null,
    columnsClassName: "split:grid-cols-[var(--reading-list)_minmax(0,1fr)]",
    // Snapped down to 8 px, so resizing the window settles in a few steps
    // and the snap never takes the paper below its minimum (992 px at
    // 1280x720: a 264 px list beside a 712 px pane).
    style: {
      "--reading-list": `${Math.max(
        READING_LIST_MIN,
        Math.floor(list / 8) * 8,
      )}px`,
    } as CSSProperties,
  };
}

/** Each tab's own name, which its rows' badges need not repeat. */
const TAB_NAMES: ReadonlySet<string> = new Set(["To review", "Approved"]);

/** One shortlisted job and its resume's state; memoized like every list row. */
const ShortlistedListRow = memo(function ShortlistedListRow(
  props: ListRowState & {
    row: ShortlistedRow;
    onDemand?: boolean;
    sheetMode?: boolean;
    /** Just approved with Approve (A): settled in place until the person moves on. */
    approvedSettled?: boolean;
    pinnedLink?: boolean;
    onActivate: (id: number) => void;
    onToggle: (id: number, shiftKey: boolean) => void;
  },
) {
  const { row } = props;
  // The same badge the job's pane shows.
  const status = shortlistedBadge(
    {
      application: row.application,
      resume: row.resume,
      endedLabel: endedLabelOf(row),
    },
    canApplyToJob(row),
    props.onDemand,
  );
  const showStatus = !TAB_NAMES.has(status.label);
  const employerBlockerLabel = row.employerNeedsYou
    ? row.employerNeedsYou.openTaskCount === 1
      ? "1 Needs you item"
      : `${row.employerNeedsYou.openTaskCount.toLocaleString()} Needs you items`
    : null;
  const employerBlockerShort = row.employerNeedsYou
    ? `${row.employerNeedsYou.openTaskCount.toLocaleString()} Needs you`
    : null;
  const employerBlockerCompact = row.employerNeedsYou
    ? `${row.employerNeedsYou.openTaskCount.toLocaleString()} blocked`
    : null;
  const level = row.resume ? LEVEL_LABEL[row.resume.level] : null;
  const pacing = !row.application ? describeEmployerPacing(row) : null;
  const linkLabel = props.pinnedLink ? "Opened from link" : null;
  const statusLine = [linkLabel, pacing, level, showStatus && employerBlockerLabel]
    .filter(Boolean)
    .join(" · ");
  const statusCandidates = [
    ...new Set([
      statusLine,
      ...(linkLabel ? [linkLabel] : []),
      // Keep the actionable Needs-you count visible even on narrow 264px lists
      // where the full "Aggressive · 6 Needs you items" would drop to "Aggressive".
      ...(level && showStatus && employerBlockerLabel
        ? [`${level} · ${employerBlockerLabel}`]
        : []),
      ...(level && showStatus && employerBlockerShort
        ? [`${level} · ${employerBlockerShort}`]
        : []),
      ...(showStatus && employerBlockerShort ? [employerBlockerShort] : []),
      ...(showStatus && employerBlockerCompact ? [employerBlockerCompact] : []),
      // Narrower, the resume's level stays and the employer's weekly limit
      // says itself in words ("1 of 3 weekly limit"), never a bare "1/3".
      ...(level && pacing && row.employerPacing
        ? [`${level} · ${row.employerPacing.used} of ${row.employerPacing.limit} weekly limit`]
        : []),
      ...(level ? [level] : []),
      ...(!level && pacing && row.employerPacing
        ? [pacing, `${row.employerPacing.used} of ${row.employerPacing.limit} weekly limit`]
        : []),
    ].filter(Boolean)),
  ];
  // The whole line in words (D3) and what each part means.
  const statusHint = [
    statusLine ? `${statusLine}.` : null,
    row.resume ? LEVEL_HINT[row.resume.level] : null,
    pacing ? describeEmployerPacingHint(row) : null,
  ]
    .filter(Boolean)
    .join(" ");
  const earlierScore = Boolean(row.fitStale || row.resume?.postingResult);
  const fitLabel =
    row.fitScore !== null && earlierScore
      ? "Earlier score"
      : describeFit(row.fitScore, row.stage).label;
  return (
    <ListRowFrame
      active={props.active}
      last={props.last}
      exiting={props.exiting}
      motion={props.motion}
      index={props.index}
      measureRef={props.measureRef}
      setSize={props.setSize}
      top={props.top}
      checked={props.checked}
      id={row.id}
      meta={[row.company, row.location].filter(Boolean).join(" · ")}
      nameParts={{
        badge:
          row.fitScore === null ? fitLabel : `${row.fitScore}, ${fitLabel}`,
        status: statusLine || null,
        trailing: props.approvedSettled
          ? "Approved"
          : showStatus
            ? status.label
            : employerBlockerLabel,
      }}
      onActivate={props.onActivate}
      onToggle={props.onToggle}
      // The score leads the third line, so the title has the whole first.
      status={
        <span className="flex min-w-0 items-center gap-1.5">
          <Fit
            labelClassName="sr-only @[22rem]/row:not-sr-only"
            score={row.fitScore}
            stage={row.stage}
            stale={earlierScore}
          />
          {statusLine ? (
            <>
              <span
                aria-hidden="true"
                className="shrink-0 [&:has(+[data-fit-none])]:invisible [&:has(+_*_[data-fit-none])]:invisible"
              >
                ·
              </span>
              <HintTip content={statusHint}>
                <span className="flex min-w-0 flex-1">
                  <FitText
                    boxClassName="min-w-0 flex-1"
                    candidates={statusCandidates}
                    title={null}
                  />
                </span>
              </HintTip>
            </>
          ) : null}
        </span>
      }
      title={row.title}
      trailing={
        <span
          className="inline-flex min-w-0 items-center gap-1.5"
          // The row's status, also when it goes unsaid because it is the
          // tab's own name: checks hold it against the job's pane.
          data-shortlist-row-status={status.label}
        >
          {props.approvedSettled ? (
            <ApprovedSettledStatus />
          ) : showStatus ? (
            status.label === "Posting unverified" ? (
              <span className="truncate text-xs text-foreground-muted">
                {status.label}
              </span>
            ) : (
              <RowStatusMark label={status.label} tone={status.tone} />
            )
          ) : employerBlockerLabel ? (
            <StatusBadge tone="warning">{employerBlockerLabel}</StatusBadge>
          ) : null}
          {props.sheetMode ? (
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 shrink-0 text-foreground-muted"
            />
          ) : null}
        </span>
      }
    />
  );
});
