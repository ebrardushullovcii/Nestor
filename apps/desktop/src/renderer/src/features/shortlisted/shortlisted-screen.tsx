import { cn } from "@renderer/lib/cn";
import type {
  ApplyEmployerNeedsYouNotice,
  ApplyJobSkip,
  ApplicationWorkState,
  JobSelectionInput,
  JobSort,
  ShortlistedPage,
  ShortlistedRow,
} from "@nestor/contracts";
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useToast } from "@renderer/components/ui/toast";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import { useAssistantContextSource } from "@renderer/features/job-finder/assistant/assistant-provider";
import {
  describeFit,
  Fit,
  isSelected,
  ListDetailLayout,
  ListPane,
  ListRowFrame,
  NO_SELECTION,
  clearSelected,
  CountFigure,
  countText,
  plural,
  stepSelectAll,
  toggleSelection,
  useDetailSheet,
  useListKeys,
  useSelectAllCount,
  useStoreList,
  type ListRowState,
  type ListSelection,
  besideList,
} from "@renderer/features/job-lists";

import {
  APPLICATION_BADGE,
  describeResume,
  LEVEL_HINT,
  LEVEL_LABEL,
} from "./resume-format";
import { ResumePane } from "./resume-pane";
import { describeError, useResume } from "./use-resume";
import { ListEmpty } from "../job-lists/list-empty";
import { useAssistantListView } from "../job-lists/use-assistant-list-view";
import { useEffectWhileKeptRouteShown } from "../job-finder/lib/kept-route-visibility";
import { applyFailureLine } from "../applications/apply-failure";

type Tab = "shortlisted" | "resume";
type ShortlistedSort = Extract<JobSort, "best_fit" | "recent">;

const FILTER_ID = "shortlisted-filter";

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
    case "resume_failed":
      return ["Resume writing failed.", job.detail].filter(Boolean).join(" ");
    case "application_exists":
      return [
        job.applicationState
          ? existingApplication[job.applicationState]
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

/**
 * Shortlisted: every shortlisted job's resume is written as soon as it lands
 * here. Read each one, edit it if you like, approve it if you like; Apply
 * takes any written resume, approved or not, from either tab.
 */
export function ShortlistedScreen() {
  const { showToast } = useToast();
  const [searchParams] = useSearchParams();
  const navigationKey = useLocation().key;
  // `?tab=approved` opens the Approved list (Home's "Apply to approved jobs").
  const [tab, setTab] = useState<Tab>(() =>
    searchParams.get("tab") === "approved" ? "resume" : "shortlisted",
  );
  const [text, setText] = useState("");
  const [sort, setSort] = useState<ShortlistedSort>("best_fit");
  const [activeId, setActiveId] = useState<number | null>(null);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // The paper needs its width: beside a narrowed list where the split can
  // give it complete lines at a readable scale, and as a sheet over the list
  // where it cannot (1024 wide, or beside the docked assistant).
  const reading = useReadingLayout();
  const sheet = useDetailSheet({ always: reading.sheet });
  // The window narrows (or the assistant docks) while a resume is read
  // beside the list: the resume stays in front, now as the sheet.
  const readingWas = useRef<boolean | null>(null);
  const { setOpen: setSheetOpen } = sheet;
  useEffect(() => {
    if (!reading.measured) return;
    const was = readingWas.current;
    readingWas.current = reading.sheet;
    if (was === false && reading.sheet && activeIdRef.current !== null)
      setSheetOpen(true);
  }, [reading.measured, reading.sheet, setSheetOpen]);
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  const [busy, setBusy] = useState<
    "approve" | "approve_apply" | "apply" | "move" | null
  >(null);
  const [applySkips, setApplySkips] = useState<ApplyJobSkip[]>([]);
  const [applyEmployerNotices, setApplyEmployerNotices] = useState<
    ApplyEmployerNeedsYouNotice[]
  >([]);
  const approvalPending = useRef(false);
  const requestedApproved = searchParams.get("tab") === "approved";
  useEffectWhileKeptRouteShown(() => {
    if (!requestedApproved) return;
    setTab("resume");
    setText("");
    setSelection(NO_SELECTION);
  }, [requestedApproved, navigationKey]);
  const view = useResume(activeId);
  const list = useStoreList<
    ShortlistedRow,
    ShortlistedPage["counts"],
    Pick<
      ShortlistedPage,
      | "readyResumeCount"
      | "bulkApplyReadyCount"
      | "bulkApplyReadyWithoutEmployerBlockersCount"
      | "employerNeedsYouBlockers"
    >
  >({
    key: JSON.stringify([tab, text, sort]),
    load: ({ cursor, limit }) =>
      window.nestor.resumes.run("list_shortlisted", {
        stage: tab,
        text,
        sort,
        cursor,
        limit,
      }),
    refreshOn: (change) =>
      change.cause === "settings" ||
      change.stages.includes("shortlisted") ||
      change.stages.includes("resume"),
  });
  const {
    selectedCount,
    counting,
    total: matching,
    totalCapped,
  } = useSelectAllCount({
    key: JSON.stringify([tab, text, list.counts[tab]]),
    selection,
    total: list.total,
    totalCapped: list.totalCapped,
    count: () =>
      window.nestor.jobs
        .run("count_jobs", { stage: tab, text })
        .then((result) => result.total),
  });
  const selectedText = `${selectedCount.toLocaleString()}${
    totalCapped && selection.all ? "+" : ""
  }`;
  const readyRows = list.rows.filter((row) => row.resume?.state === "ready");
  const readyTotal = list.readyResumeCount ?? 0;
  const bulkReadyRows = list.rows.filter((row) => row.canApplyInBulk);
  const bulkReadyTotal = list.bulkApplyReadyCount ?? 0;
  const employerBlockers = list.employerNeedsYouBlockers ?? [];
  const unblockedBulkTotal =
    list.bulkApplyReadyWithoutEmployerBlockersCount ?? bulkReadyTotal;
  const blockedBulkCount = Math.max(0, bulkReadyTotal - unblockedBulkTotal);
  const singleApplyReadyRows = list.rows.filter(
    (row) =>
      row.canApply ?? (row.canApplyInBulk || row.resume?.state === "ready"),
  );
  // Explicit selections and exclusions only come from loaded rows.
  const readySelected = selection.all
    ? Math.max(
        0,
        readyTotal -
          readyRows.filter((row) => selection.ids.has(row.id)).length,
      )
    : readyRows.filter((row) => selection.ids.has(row.id)).length;
  const applySelected = selection.all
    ? Math.max(
        0,
        bulkReadyTotal -
          bulkReadyRows.filter((row) => selection.ids.has(row.id)).length,
      )
    : selection.loadedAll || selection.ids.size > 1
      ? bulkReadyRows.filter((row) => selection.ids.has(row.id)).length
      : singleApplyReadyRows.filter((row) => selection.ids.has(row.id)).length;
  const readyToApply = selectedCount > 0 ? applySelected : bulkReadyTotal;
  const notReadyToApprove = selectedCount - readySelected;

  // Arriving with nothing to review while approved jobs wait opens Approved,
  // where the jobs are. A link, a tab or an Assistant view chooses for itself.
  const [arriving, setArriving] = useState(false);
  const choosesTab =
    requestedApproved || searchParams.has("jobId") || searchParams.has("jobs");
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
  const linkedJob = Number(searchParams.get("jobId") ?? "");
  const pinnedId = useRef<number | null>(null);
  useEffect(() => {
    if (!Number.isInteger(linkedJob) || linkedJob <= 0) return;
    void window.nestor.jobs.run("get_job", { id: linkedJob }).then((job) => {
      if (job?.stage !== "shortlisted" && job?.stage !== "resume") return;
      pinnedId.current = job.id;
      setActiveId(job.id);
      setTab(job.stage);
      setText("");
    });
  }, [linkedJob, navigationKey]);

  // A new list starts with nothing ticked (still in select mode, if it was)
  // and its first (or linked) job open.
  useEffect(() => {
    setSelection(clearSelected);
    setActiveId(pinnedId.current);
    pinnedId.current = null;
  }, [tab, text]);
  // When the open job leaves this tab (sent, moved or approved elsewhere),
  // the one after it opens, or nothing when the tab is empty. A linked job
  // that isn't among the loaded rows stays open.
  const shownRows = useRef<readonly ShortlistedRow[]>([]);
  useEffect(() => {
    const before = shownRows.current;
    shownRows.current = list.rows;
    if (list.loading) return;
    if (activeId === null) {
      setActiveId(list.rows[0]?.id ?? null);
      return;
    }
    const at = before.findIndex((row) => row.id === activeId);
    if (at < 0 || list.rows.some((row) => row.id === activeId)) return;
    const still = new Set(list.rows.map((row) => row.id));
    const next =
      before.slice(at + 1).find((row) => still.has(row.id)) ??
      list.rows[Math.min(at, list.rows.length - 1)];
    setActiveId(next?.id ?? null);
  }, [activeId, list.loading, list.rows]);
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
      if (view.text !== undefined) setText(view.text);
      return changed;
    },
  });

  const latest = useRef({
    list,
    activeId,
    view,
    selection,
    tab,
    text,
    sort,
    busy,
  });
  latest.current = { list, activeId, view, selection, tab, text, sort, busy };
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
          toReview: list.counts.shortlisted,
          approved: list.counts.resume,
          text,
          allSelected: selection.all,
          except: selection.all ? [...selection.ids] : [],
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

  /** The ticked jobs, or the open one when none are ticked. */
  const target = useCallback((): JobSelectionInput | null => {
    const { selection, activeId, tab, text } = latest.current;
    if (selection.all)
      return { filter: { stage: tab, text }, except: [...selection.ids] };
    if (selection.ids.size > 0) return { ids: [...selection.ids] };
    return activeId !== null ? { ids: [activeId] } : null;
  }, []);

  /** The job to open after `gone` leave the list: the next one still here. */
  const nextAfter = useCallback((gone: (id: number) => boolean) => {
    const { list, activeId } = latest.current;
    const index = list.rows.findIndex((row) => row.id === activeId);
    return (
      list.rows.slice(index + 1).find((row) => !gone(row.id)) ??
      [...list.rows].reverse().find((row) => !gone(row.id)) ??
      null
    );
  }, []);

  /**
   * An action that empties a filtered list takes the filter away too: the
   * person is never left on "No job matches" while jobs still wait here.
   */
  const clearFilterIfEmptied = useCallback((gone: (id: number) => boolean) => {
    const { list, text } = latest.current;
    if (
      text.trim() !== "" &&
      list.nextCursor === null &&
      list.rows.every((row) => gone(row.id))
    )
      setText("");
  }, []);

  /** Approves the open resume, or the ticked ones, and opens the next. */
  const approve = useCallback(
    async (options: { queueApply?: boolean } = {}) => {
      const { activeId, view, selection, tab, text, sort, busy } =
        latest.current;
      if (busy !== null || approvalPending.current) return;
      const ticked = selection.all || selection.ids.size > 0;
      if (!ticked && (activeId === null || view.resume?.state !== "ready"))
        return;
      approvalPending.current = true;
      setBusy(options.queueApply ? "approve_apply" : "approve");
      const approved: number[] = [];
      let queuedCount = 0;
      let queueError: string | null = null;
      try {
        if (
          view.job &&
          (ticked
            ? isSelected(selection, view.job.id)
            : view.job.id === activeId)
        )
          await view.flush();
        const ids: number[] = [];
        if (selection.all) {
          // Resolve the selection before any approval moves rows or changes a cursor.
          let cursor: string | null = null;
          do {
            const page: ShortlistedPage = await window.nestor.resumes.run(
              "list_shortlisted",
              {
                stage: tab,
                text,
                sort,
                cursor,
                limit: 200,
              },
            );
            for (const row of page.rows)
              if (
                isSelected(selection, row.id) &&
                row.resume?.state === "ready"
              )
                ids.push(row.id);
            cursor = page.nextCursor;
          } while (cursor !== null);
        } else if (ticked) {
          for (const id of selection.ids) {
            const candidate = await window.nestor.resumes.run("get_resume", {
              jobId: id,
            });
            if (
              candidate.job.stage === tab &&
              candidate.resume?.state === "ready"
            )
              ids.push(id);
          }
        } else if (activeId !== null) ids.push(activeId);
        if (ids.length === 0)
          showToast({
            title: "No resumes are ready to approve yet",
            description: "They stay in To review.",
          });
        for (const id of ids) {
          await window.nestor.resumes.run("approve_resume", { jobId: id });
          approved.push(id);
        }
        const jobFinder = (window.nestor as Partial<typeof window.nestor>)
          .jobFinder;
        if (options.queueApply && approved.length > 0 && jobFinder?.applyJobs) {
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
        const next = nextAfter((id) => gone.has(id));
        latest.current.list.removeRows((id) => gone.has(id));
        setActiveId(next?.id ?? null);
        setSelection(NO_SELECTION);
        clearFilterIfEmptied((id) => gone.has(id));
        setBusy(null);
        approvalPending.current = false;
        if (approved.length > 0) {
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
          } else if (options.queueApply && queuedCount > 0) {
            showToast({
              id: "shortlisted-approve",
              title:
                approved.length === 1 && !ticked
                  ? `Approved & applying to ${view.job?.title ?? "the job"}`
                  : `Approved & applying to ${plural(queuedCount, "job")}`,
              description: "Each one moves to Applications once it is sent.",
              tone: "success",
            });
          } else if (options.queueApply) {
            showToast({
              id: "shortlisted-approve",
              title:
                approved.length === 1 && !ticked
                  ? `Approved ${view.job?.title ?? "the resume"}, but Apply skipped it`
                  : `Approved ${plural(approved.length, "resume")}, but Apply skipped them`,
              description:
                "Check the notice above or retry from Approved.",
              tone: "warning",
            });
          } else {
            showToast({
              id: "shortlisted-approve",
              title:
                approved.length === 1 && !ticked
                  ? `Approved ${view.job?.title ?? "the resume"}`
                  : `Approved ${plural(approved.length, "resume")}`,
              description: "It waits in Approved. Apply works from either tab.",
              tone: "success",
            });
          }
        }
      }
    },
    [clearFilterIfEmptied, nextAfter, showToast],
  );

  const approveAndApply = useCallback(
    () => approve({ queueApply: true }),
    [approve],
  );

  // Jobs this screen just sent to Apply: if Apply fails one before it is
  // sent, the "Applying to…" toast is replaced by the failure, naming the
  // job, wherever the person is in the app.
  const applyWatch = useRef(new Set<number>());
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
          const failed = rows.filter((row) => row.state === "failed");
          for (const row of rows)
            if (!["queued", "running"].includes(row.state))
              applyWatch.current.delete(row.jobId);
          const first = failed[0];
          if (!first) return;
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
  }, [showToast]);

  /**
   * Applies the ticked jobs or open job, or makes a bulk choice across
   * the matching tab or the loaded page.
   */
  const apply = useCallback(
    async (
      scope: "target" | "all" | "page" = "target",
      options: { skipEmployersWithOpenNeedsYou?: boolean } = {},
    ) => {
      const input: JobSelectionInput | null =
        scope === "all"
          ? {
              filter: { stage: latest.current.tab, text: latest.current.text },
              except: [],
            }
          : scope === "page"
            ? {
                ids: latest.current.list.rows
                  .filter((row) => row.canApplyInBulk)
                  .map((row) => row.id),
              }
            : target();
      if (!input || ("ids" in input && input.ids.length === 0)) return;
      const bulk =
        scope !== "target" ||
        !("ids" in input) ||
        input.ids.length > 1 ||
        latest.current.selection.loadedAll;
      setApplySkips([]);
      setApplyEmployerNotices([]);
      setBusy("apply");
      try {
        const result = await window.nestor.jobFinder.applyJobs({
          selection: input,
          ...(bulk ? { bulk: true } : {}),
          ...(options.skipEmployersWithOpenNeedsYou
            ? { skipEmployersWithOpenNeedsYou: true }
            : {}),
        });
        setSelection(NO_SELECTION);
        setApplySkips(result.skipped);
        setApplyEmployerNotices(result.employerNeedsYouNotices ?? []);
        for (const id of result.queuedJobIds) applyWatch.current.add(id);
        const employerNoticeText =
          result.employerNeedsYouNotices &&
          result.employerNeedsYouNotices.length > 0
            ? `${result.employerNeedsYouNotices.map((notice) => `${notice.company} (${notice.openTaskCount} open)`).join(", ")} already have unresolved Needs you items.`
            : null;
        showToast({
          id: "shortlisted-apply",
          title:
            result.queued > 0
              ? `Applying to ${plural(result.queued, "job")}`
              : "No applications queued",
          description:
            employerNoticeText ??
            (result.skipped.length > 0
              ? "See the jobs that weren’t queued in Shortlisted."
              : result.queued > 0
                ? "Each one moves to Applications once it is sent."
                : "No jobs match this selection now."),
          tone:
            result.queued === 0 || employerNoticeText ? "warning" : "neutral",
        });
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        setBusy(null);
      }
    },
    [showToast, target],
  );

  /** Sends the ticked jobs, or the open one, back to Find jobs, with Undo. */
  const moveBack = useCallback(async () => {
    const input = target();
    if (!input) return;
    const gone = (id: number) =>
      "ids" in input
        ? input.ids.includes(id)
        : !(input.except ?? []).includes(id);
    const next = nextAfter(gone);
    latest.current.list.removeRows(gone);
    setActiveId(next?.id ?? null);
    setSelection(NO_SELECTION);
    clearFilterIfEmptied(gone);
    setBusy("move");
    try {
      const result = await window.nestor.jobs.run("move_jobs", {
        selection: input,
        to: "found",
      });
      const { moveId } = result;
      // The rows left at once; if the store moved none, show what it holds.
      if (result.moved === 0) void latest.current.list.refresh();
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
      void latest.current.list.refresh();
    } finally {
      setBusy(null);
    }
  }, [clearFilterIfEmptied, nextAfter, showToast, target]);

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
  // editing: the edit is saved first.
  useEffectWhileKeptRouteShown(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
      if (latest.current.tab !== "shortlisted") return;
      if (
        event.target instanceof Element &&
        (event.target.closest("[data-assistant-sidebar]") ||
          event.target.closest("[data-rewrite-note-form]") ||
          event.target.closest("[data-inline-diff-editor]"))
      )
        return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      void approveAndApply();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [approveAndApply]);

  const toggle = useCallback(
    (id: number, shiftKey: boolean) =>
      setSelection((current) =>
        toggleSelection(current, id, shiftKey, latest.current.list.rows),
      ),
    [],
  );
  const toReview = list.counts.shortlisted;
  const approved = list.counts.resume;
  const navigate = useNavigate();
  const findJobs = {
    label: "Find jobs",
    onClick: () => void navigate("/job-finder/discovery"),
  };

  // The tab says some jobs are here but the list came back empty: the list
  // or the count is a moment behind (an approval just moved a job). Read
  // once more before saying "nothing here", instead of showing "No approved
  // resumes yet" under "Approved 2".
  const listKey = JSON.stringify([tab, text]);
  const disagree =
    !list.loading &&
    text === "" &&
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

  const jobsText = (count: number, capped = false) =>
    `${count.toLocaleString()}${capped ? "+" : ""} ${count === 1 ? "job" : "jobs"}`;
  const activeApplicationRows = list.rows.filter(
    ({ application }) =>
      application?.status === "applying" ||
      application?.status === "ready" ||
      application?.status === "needs_you" ||
      application?.status === "uncertain",
  );
  // Every apply-ready job across all matching pages already has an active application.
  const allApplying =
    selectedCount === 0 &&
    bulkReadyTotal === 0 &&
    activeApplicationRows.length > 0 &&
    (readyTotal === 0 ||
      readyRows.length === readyTotal ||
      list.nextCursor !== null);
  // The pending label follows where each one really is: an application
  // waiting on an answer or a Send, or sent but unconfirmed, is no longer
  // "applying".
  const appliesBy = (
    status: "applying" | "ready" | "needs_you" | "uncertain",
  ) =>
    activeApplicationRows.filter((row) => row.application?.status === status)
      .length;
  const applyingLabel = (() => {
    const parts = [
      appliesBy("applying") > 0
        ? `Applying to ${jobsText(appliesBy("applying"))}`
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
    return parts.length > 0
      ? parts.join(" · ")
      : `Applying to ${jobsText(activeApplicationRows.length)}`;
  })();
  const applyLabel = allApplying
    ? applyingLabel
    : counting
      ? "Apply"
      : readyToApply === 0
        ? "No resumes ready to apply"
        : selectedCount > 0
          ? `Apply to ${jobsText(applySelected)}`
          : readyToApply === 1
            ? "Apply to 1 job"
            : `Apply to all ${jobsText(readyToApply)}`;

  return (
    <LockedScreenLayout
      contentClassName="flex flex-col overflow-hidden"
      lockContentHeight
      lockStacked
      topContent={
        // A resume open as a sheet over the list (1024, or beside the
        // docked assistant) folds the page title and tabs away: the paper
        // takes their height, and "Back to the list" brings them back.
        <div
          className={cn(
            "grid gap-3",
            reading.sheet && sheet.open && activeId !== null && "hidden",
          )}
          data-page-chrome-folded={
            reading.sheet && sheet.open && activeId !== null ? "" : undefined
          }
        >
          <PageHeader
            actions={
              list.total > 0 ? (
                <>
                  {selectedCount === 0 &&
                  bulkReadyTotal > bulkReadyRows.length &&
                  bulkReadyRows.length > 0 ? (
                    // More jobs match than this page shows.
                    <Button
                      disabled={busy !== null || list.loading}
                      onClick={() => void apply("page")}
                      size="toolbar"
                      variant="outline"
                    >
                      {`Apply to the ${jobsText(bulkReadyRows.length)} on this page`}
                    </Button>
                  ) : null}
                  <Button
                    disabled={
                      busy !== null ||
                      list.loading ||
                      counting ||
                      allApplying ||
                      readyToApply === 0
                    }
                    onClick={() =>
                      void apply(selectedCount === 0 ? "all" : "target")
                    }
                    pending={busy === "apply"}
                    size="toolbar"
                    title={
                      allApplying
                        ? "Apply is already working on each of these. Follow them in Applications."
                        : undefined
                    }
                  >
                    {applyLabel}
                  </Button>
                </>
              ) : null
            }
            description={
              tab === "shortlisted"
                ? "Resumes write themselves as jobs arrive. Read, edit if you like, approve or apply."
                : "Approved resumes. Apply takes them from here."
            }
            title="Shortlisted"
          />
          <SegmentedControl<Tab>
            className="self-start"
            label="Which shortlisted jobs"
            variant="tabs"
            onValueChange={setTab}
            options={[
              {
                value: "shortlisted",
                label: (
                  <span className="flex items-center gap-1.5">
                    To review
                    <CountFigure
                      count={toReview}
                      known={list.countsKnown}
                      slot="shortlisted:to-review"
                    />
                  </span>
                ),
                ariaLabel: `To review ${countText(toReview, list.countsKnown)}`,
              },
              {
                value: "resume",
                label: (
                  <span className="flex items-center gap-1.5">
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
          {employerBlockers.length > 0 && blockedBulkCount > 0 ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-panel) border border-(--warning-border) bg-(--warning-surface) px-3 py-2 text-xs text-(--warning-text)"
              data-shortlisted-employer-blockers
              role="status"
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  {`${plural(blockedBulkCount, "ready job")} belong to ${employerBlockers.length === 1 ? "an employer" : "employers"} with unresolved Needs you items:`}
                </span>
                {employerBlockers.slice(0, 5).map((blocker) => (
                  <button
                    key={blocker.employerKey}
                    className="underline decoration-current/50 underline-offset-2 hover:decoration-current"
                    onClick={() =>
                      void navigate(
                        `/job-finder/actions?employer=${encodeURIComponent(blocker.company)}`,
                      )
                    }
                    type="button"
                  >
                    {`${blocker.company} (${blocker.openTaskCount} open · ${blocker.waitingApplicationCount} ${blocker.waitingApplicationCount === 1 ? "app" : "apps"})`}
                  </button>
                ))}
              </div>
              {selectedCount === 0 && unblockedBulkTotal > 0 ? (
                <Button
                  disabled={busy !== null || list.loading}
                  onClick={() =>
                    void apply("all", { skipEmployersWithOpenNeedsYou: true })
                  }
                  size="toolbar"
                  variant="outline"
                >
                  {`Apply without blocked employers (${unblockedBulkTotal.toLocaleString()})`}
                </Button>
              ) : null}
            </div>
          ) : null}
          {applyEmployerNotices.length > 0 ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) px-3 py-2 text-xs text-foreground-soft"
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
                    className="font-medium text-foreground underline decoration-current/50 underline-offset-2 hover:decoration-current"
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
                size="toolbar"
                variant="ghost"
              >
                Dismiss
              </Button>
            </div>
          ) : null}
          {applySkips.length > 0 ? (
            <details className="min-w-0 text-sm">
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
          ) : null}
        </div>
      }
    >
      <ListDetailLayout
        columnsClassName={reading.columnsClassName}
        rootRef={reading.ref}
        rootStyle={reading.style}
        sheet={{ open: sheet.open && activeId !== null, onClose: sheet.close }}
        sheetAlways={reading.sheet}
        sheetOverAssistant
        state={{
          stage: tab,
          text,
          selectedIds: [...selection.ids],
          all: selection.all,
        }}
        detail={
          <ResumePane
            application={
              list.rows.find((row) => row.id === activeId)?.application ?? null
            }
            employerNeedsYou={
              list.rows.find((row) => row.id === activeId)?.employerNeedsYou ??
              null
            }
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
            onMoveBack={() => void moveBack()}
            bulkActive={selectedCount > 0}
            view={view}
          />
        }
        list={
          <ListPane<ShortlistedRow>
            activeId={activeId}
            bulkActions={
              <>
                {tab === "shortlisted" && notReadyToApprove > 0 ? (
                  // Why Approve counts fewer than are ticked, or is off.
                  <span className="hidden truncate text-(length:--text-small) text-foreground-soft @2xl/listbar:inline">
                    {`${notReadyToApprove.toLocaleString()} resumes not ready`}
                  </span>
                ) : null}
                <Button
                  aria-label={
                    tab !== "shortlisted"
                      ? `Apply to ${applySelected.toLocaleString()} selected`
                      : notReadyToApprove > 0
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
                    void (tab === "shortlisted" ? approve() : apply())
                  }
                  pending={
                    tab === "shortlisted"
                      ? busy === "approve"
                      : busy === "approve" ||
                        busy === "approve_apply" ||
                        busy === "apply"
                  }
                  size="toolbar"
                >
                  {`${tab === "shortlisted" ? "Approve" : "Apply"} ${
                    counting
                      ? ""
                      : (tab === "shortlisted"
                          ? readySelected
                          : applySelected
                        ).toLocaleString()
                  }`.trim()}
                </Button>
                {tab === "shortlisted" ? (
                  // A written resume can be applied with as it is: approval
                  // is the person's marker, never a step before Apply.
                  <Button
                    aria-label={`Apply to ${applySelected.toLocaleString()} selected`}
                    disabled={busy !== null || counting || applySelected === 0}
                    onClick={() => void apply()}
                    pending={busy === "apply"}
                    size="toolbar"
                    variant="outline"
                  >
                    {`Apply ${counting ? "" : applySelected.toLocaleString()}`.trim()}
                  </Button>
                ) : null}
                <Button
                  aria-label={`Move back ${selectedText} selected`}
                  disabled={busy !== null || counting}
                  onClick={() => void moveBack()}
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
              text
                ? null
                : tab === "shortlisted"
                  ? "Jobs you shortlist next appear here once their resumes are written."
                  : "Approved resumes wait here until Apply sends them."
            }
            empty={
              text ? (
                <ListEmpty
                  action={{ label: "Clear filter", onClick: () => setText("") }}
                  detail={
                    list.counts[tab] > 0
                      ? `${jobsText(list.counts[tab])} in ${tab === "shortlisted" ? "To review" : "Approved"} don't match it.`
                      : null
                  }
                  title={`No job matches “${text.trim()}”`}
                />
              ) : tab === "shortlisted" ? (
                <ListEmpty
                  action={
                    approved > 0
                      ? {
                          label: `See ${plural(approved, "approved job")}`,
                          onClick: () => setTab("resume"),
                        }
                      : findJobs
                  }
                  detail="Shortlist jobs in Find jobs and their resumes start writing here."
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
                onActivate={(id) => {
                  setActiveId(id);
                  sheet.openIfStacked();
                }}
                onToggle={toggle}
                row={row}
              />
            )}
            rows={list.rows}
            selectedCount={selectedCount}
            selection={selection}
            toolbar={
              <>
                <Input
                  aria-label="Find a shortlisted job"
                  className="h-8 min-w-0 flex-1"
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
                    setSort(
                      event.target.value === "recent" ? "recent" : "best_fit",
                    );
                    setSelection(clearSelected);
                  }}
                  value={sort}
                >
                  <option value="best_fit">Best fit</option>
                  <option value="recent">Recent</option>
                </select>
              </>
            }
            total={matching}
            totalCapped={totalCapped}
            windowed
          />
        }
      />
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
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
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
          Math.max(
            READING_LIST_MIN,
            width - READING_GAP - READING_DETAIL_MIN - 96,
          ),
        );
  return {
    ref,
    sheet,
    measured: width !== null,
    columnsClassName: "split:grid-cols-[var(--reading-list)_minmax(0,1fr)]",
    // Snapped to 16 px, so resizing the window settles in a few steps.
    style: {
      "--reading-list": `${Math.round(list / 16) * 16}px`,
    } as CSSProperties,
  };
}

/** Each tab's own name, which its rows' badges need not repeat. */
const TAB_NAMES: ReadonlySet<string> = new Set(["To review", "Approved"]);

/** One shortlisted job and its resume's state; memoized like every list row. */
const ShortlistedListRow = memo(function ShortlistedListRow(
  props: ListRowState & {
    row: ShortlistedRow;
    onActivate: (id: number) => void;
    onToggle: (id: number, shiftKey: boolean) => void;
  },
) {
  const { row } = props;
  const status = row.application
    ? APPLICATION_BADGE[row.application.status]
    : describeResume(row.resume);
  const showStatus = !TAB_NAMES.has(status.label);
  const employerBlockerLabel = row.employerNeedsYou
    ? `${row.employerNeedsYou.openTaskCount} employer Needs you`
    : null;
  const fitLabel =
    row.fitScore !== null && row.fitStale
      ? "Earlier score"
      : describeFit(row.fitScore, row.stage).label;
  return (
    <ListRowFrame
      active={props.active}
      exiting={props.exiting}
      motion={props.motion}
      index={props.index}
      setSize={props.setSize}
      top={props.top}
      badge={
        <Fit
          labelClassName="sr-only @xs/row:not-sr-only"
          score={row.fitScore}
          stage={row.stage}
          stale={row.fitStale === true}
        />
      }
      checked={props.checked}
      id={row.id}
      meta={[row.company, row.location].filter(Boolean).join(" · ")}
      nameParts={{
        badge:
          row.fitScore === null ? fitLabel : `${row.fitScore}, ${fitLabel}`,
        status: row.resume ? `${LEVEL_LABEL[row.resume.level]} resume` : null,
        trailing: showStatus ? status.label : employerBlockerLabel,
      }}
      onActivate={props.onActivate}
      onToggle={props.onToggle}
      status={
        row.resume ? (
          <span title={LEVEL_HINT[row.resume.level]}>
            {LEVEL_LABEL[row.resume.level]} resume
            {showStatus && employerBlockerLabel
              ? ` · ${employerBlockerLabel}`
              : ""}
          </span>
        ) : showStatus && employerBlockerLabel ? (
          <span>{employerBlockerLabel}</span>
        ) : null
      }
      title={row.title}
      trailing={
        showStatus ? (
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
        ) : employerBlockerLabel ? (
          <StatusBadge tone="warning">{employerBlockerLabel}</StatusBadge>
        ) : null
      }
    />
  );
});
