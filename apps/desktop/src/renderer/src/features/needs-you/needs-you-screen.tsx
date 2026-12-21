import { HintTip } from "@renderer/components/ui/tooltip";
import { CreateAnswerPane } from "./create-answer-pane";
import {
  formatUncertainCheckedCue,
  isUncertainRowAiChecked,
  latestReceiptCheckAt,
  summarizeBatchReceiptCheck,
} from "./uncertain-send-helpers";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowUpRight, ChevronRight, Sparkles } from "lucide-react";
import {
  needsYouWorkload,
  normalizeEmployerKey,
  type ApplicationListPage,
  type ApplicationRow,
  type EmployerNeedsYouSummary,
  type NeedsYouCounts,
  type NeedsYouKind,
  type NeedsYouTask,
  type SavedFormAnswerSummary,
} from "@nestor/contracts";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAssistantNeedsView } from "@renderer/features/job-lists/use-assistant-list-view";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useToast, type ToastInput } from "@renderer/components/ui/toast";
import { HOLD_MS } from "../job-lists/use-store-list";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import {
  DetailSheetBack,
  useDetailSheet,
  EmptyPane,
  clearSelected,
  countSelected,
  isSelected,
  LIST_DETAIL_REGION_ID,
  LIST_ROW_SELECT_PAD_CLASS,
  ListDetailLayout,
  ListPane,
  ListRowFrame,
  NO_SELECTION,
  stepSelectAll,
  toggleSelection,
  useListKeys,
  useStoreList,
  type ListSelection,
  CountFigure,
  countText,
  besideList,
} from "@renderer/features/job-lists";
import { handoffText } from "./handoff-text";
import { TaskPane, type AnswerReceipt } from "./task-pane";
import { describeFailure } from "../job-finder/lib/describe-failure";
import {
  AnswerProgressRows,
  useAnswerProgress,
  type AnswerFollowUp,
  type AnsweredWith,
  type AnswerRecipient,
  type RetainedAnswer,
} from "./answer-progress";
import { runTriage, useTriage, useUndoableAction } from "./use-triage";
import {
  EmployerAnswersSection,
  splitEmployerAnswers,
  useEmployerAnswers,
} from "./employer-answers";
import { SavedAnswerPane, savedAnswerOptions } from "./saved-answer-pane";
import { SourceNeedPane } from "./source-need-pane";
import { AiAccountNeedItem } from "./ai-account-need";
import { useAiAccountNeeds } from "./use-ai-account-needs";
import { SiteProfileStepsNotice } from "./site-profile-steps";
import {
  NeedsYouWorkbenchScreen,
  SavedAnswersLink,
  VIEW_HINTS,
  workbenchWorkload,
  type NeedsYouView,
} from "./needs-you-workbench-screen";
import { onApplicationChanges } from "./application-changes";
import {
  beginNeedsYouPage,
  countOpenNeedsYouTasks,
  refreshNeedsYouCounts,
  useNeedsYouCounts,
  useSiteProfileSteps,
} from "./use-needs-you-count";
import { useNeedsSelection } from "./use-needs-selection";
import {
  currentWorkItem,
  siteCheck,
  useWorkThrough,
  workThrough,
  type WorkItem,
} from "./work-through";
import { openPreparedApplication } from "@renderer/features/applications/open-application";
import { unclearReceiptCheck } from "@renderer/features/applications/receipt-basis";
import { ApplicationDetail } from "@renderer/features/applications/application-detail";
import { isUnfilledDeclinedApplication } from "@renderer/features/job-finder/lib/application-work-state";
import { SelectableRow } from "@renderer/components/ui/selectable-row";
import {
  jobFinderListRowClassName,
  jobFinderListRowLinesClassName,
  jobFinderListRowMetaClassName,
  jobFinderListRowStatusClassName,
  jobFinderListRowTitleClassName,
} from "@renderer/features/job-finder/components/list-row";
import { cn } from "@renderer/lib/cn";
import { ListEmpty } from "@renderer/features/job-lists/list-empty";

/**
 * Job sites on one host share one sign-in, so sign-ins merge by host.
 * Security checks stay separate from sign-in and one per source.
 */
interface SiteRow {
  /** The first task's id: the row's id in the list and the selection. */
  id: number;
  kind: "sign_in" | "captcha";
  host: string;
  label: string;
  tasks: NeedsYouTask[];
}
type Item = NeedsYouTask | SiteRow | SavedFormAnswerSummary;
const isSite = (row: Item): row is SiteRow => "tasks" in row;
const EMPTY_COUNTS: NeedsYouCounts = {
  question: 0,
  sign_in: 0,
  captcha: 0,
  mfa: 0,
  other: 0,
  saved: 0,
};
const KIND = {
  question: "Needs your answer",
  sign_in: "Sign in",
  captcha: "CAPTCHA",
  mfa: "Verification",
  other: "Site step",
};
/** What a `?kind=` link (from Home) narrows the list to. */
const KIND_FILTER_LABEL: Record<NeedsYouKind, string> = {
  question: "Questions for applications",
  sign_in: "Site sign-ins",
  captcha: "CAPTCHA checks",
  mfa: "Verification codes",
  other: "Steps to finish on a site",
};

/** The company and role waiting on a task, and how many more wait too. */
function waitingLabel(waiting: {
  company: string;
  title: string;
  count: number;
}) {
  const label = [waiting.company, waiting.title].filter(Boolean).join(" · ");
  return waiting.count > 1 ? `${label} and ${waiting.count - 1} more` : label;
}

/** A site as a person names it: its host, without "www.". */
function siteName(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

function mergeSites(tasks: readonly NeedsYouTask[]): SiteRow[] {
  const byKey = new Map<string, SiteRow>();
  for (const task of tasks) {
    if (!task.source) continue;
    const host = siteName(task.source.url) ?? task.source.url;
    const siteKind = task.kind === "captcha" ? "captcha" : "sign_in";
    const key =
      siteKind === "captcha"
        ? `captcha:${task.source.id}`
        : `sign_in:${host}`;
    const row = byKey.get(key);
    if (row) row.tasks.push(task);
    else
      byKey.set(key, {
        id: task.id,
        kind: siteKind,
        host,
        label: task.source.label,
        tasks: [task],
      });
  }
  return [...byKey.values()];
}

/**
 * Every item the Needs you filter matches, page by page: the items holding
 * up applications, then the sign-ins for job sites merged by site, as the
 * list shows them. What "all selected" covers, loaded or not.
 */
export async function readEveryMatchingTask(filter: {
  text: string;
  kind: NeedsYouKind | null;
  employer?: string;
}): Promise<(NeedsYouTask | SiteRow)[]> {
  const employer = filter.employer?.trim() ?? "";
  const read = async (group: "applications" | "sites") => {
    const rows: NeedsYouTask[] = [];
    let after = 0;
    for (;;) {
      const page = await window.nestor.needsYou.run("list_needs_you", {
        after,
        limit: 200,
        text: filter.text,
        kind: filter.kind,
        ...(employer ? { employer } : {}),
        group,
      });
      rows.push(...page.rows);
      if (page.nextCursor === null || page.rows.length === 0) return rows;
      after = page.nextCursor;
    }
  };
  if (employer) return read("applications");
  const [applications, sites] = await Promise.all([
    read("applications"),
    read("sites"),
  ]);
  return [...applications, ...mergeSites(sites)];
}

function toWorkItem(row: NeedsYouTask | SiteRow): WorkItem {
  return isSite(row)
    ? {
        id: row.id,
        kind: "site",
        siteKind: row.kind,
        label: row.label,
        taskIds: row.tasks.map((task) => task.id),
        sources: row.tasks.flatMap((task) =>
          task.source ? [{ id: task.source.id, url: task.source.url }] : [],
        ),
      }
    : {
        id: row.id,
        kind: "task",
        label: row.prompt,
        taskIds: [row.id],
        sources: [],
      };
}

const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

function failureToast(error: unknown, action: string): ToastInput {
  const failure = describeFailure(error, { action });
  return {
    title: failure.headline ?? failure.sentence,
    ...(failure.headline ? { description: failure.sentence } : {}),
    tone: "warning",
  };
}

/** The list and workbench share these application queues. A late read
 * must not bring a settled send or a closed form back onto the screen. */
function useApplicationNeeds(state: "ready" | "uncertain") {
  const [rows, setRows] = useState<ApplicationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    const list = window.nestor.jobFinder?.listApplications;
    if (!list) {
      setLoading(false);
      return;
    }
    try {
      const next = new Map<number, ApplicationRow>();
      let cursor: string | null = null;
      do {
        const page: ApplicationListPage = await list({
          state,
          limit: state === "ready" ? 50 : 20,
          ...(cursor ? { cursor } : {}),
        });
        if (read !== latest.current) return;
        for (const row of page.rows)
          if (
            (row.state === state ||
              (state === "uncertain" && row.uncertainSendCount)) &&
            !row.unfilledReady &&
            !isUnfilledDeclinedApplication(row)
          )
            next.set(row.id, row);
        cursor = page.nextCursor;
      } while (cursor);
      setRows([...next.values()]);
      setError(null);
    } catch (failure) {
      if (read === latest.current)
        setError(describeFailure(failure).sentence);
    } finally {
      if (read === latest.current) setLoading(false);
    }
  }, [state]);
  useEffect(() => {
    const unsubscribe = onApplicationChanges(refresh, () => latest.current++, [
      "tracker",
    ]);
    void refresh();
    return () => {
      latest.current++;
      unsubscribe();
    };
  }, [refresh]);
  const remove = useCallback((id: number) => {
    latest.current++;
    setRows((previous) => previous.filter((row) => row.id !== id));
  }, []);
  return { rows, loading, error, remove, refresh };
}

function useOpenReady() {
  const { showToast } = useToast();
  const [opening, setOpening] = useState<number | null>(null);
  const openReady = async (id: number) => {
    setOpening(id);
    try {
      if (!(await openPreparedApplication(id, showToast)))
        showToast({
          title: "This form is no longer open. Find it in Applications.",
          tone: "warning",
        });
    } catch (error) {
      showToast(failureToast(error, "open this application form"));
    } finally {
      setOpening(null);
    }
  };
  return { opening, openReady };
}

type NeedsViewProps = {
  onView: (view: NeedsYouView) => void;
  followUp: AnswerFollowUp;
};

// Keep a live progress row until the corresponding action is actually visible.
// A later send or a new question can move it back out of these queues.
function useAnsweredQueues(
  recipients: readonly AnswerRecipient[],
  uncertain: ApplicationRow[],
  ready?: ApplicationRow[],
) {
  return useMemo(() => {
    const answered = new Map(recipients.map((role) => [role.id, role.jobId]));
    const shown = new Set<number>();
    const recentFirst = (rows: ApplicationRow[]) => {
      if (!answered.size) return rows;
      const recent = [];
      const rest = [];
      for (const row of rows) {
        if (answered.get(row.id) === row.jobId) {
          shown.add(row.id);
          recent.push(row);
        } else rest.push(row);
      }
      return recent.length ? [...recent, ...rest] : rows;
    };
    return {
      ready: recentFirst(ready ?? []),
      uncertain: recentFirst(uncertain),
      shown,
      progress: shown.size
        ? recipients.filter((role) => !shown.has(role.id))
        : recipients,
    };
  }, [recipients, uncertain, ready]);
}

function SubmissionLink({ row }: { row: ApplicationRow }) {
  const label =
    [row.company, row.title].filter(Boolean).join(" · ") || "Application";
  const lastWord = label.trimEnd().lastIndexOf(" ") + 1;
  return (
    <HintTip content="Open submission record in Applications">
      <Link
        className="group block min-h-6 w-fit max-w-full rounded-(--radius-small) py-0.5 text-sm font-medium wrap-break-word text-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:text-primary focus-visible:underline focus-ring"
        to={`/job-finder/applications?jobId=${row.jobId}`}
      >
        {label.slice(0, lastWord)}
        {/* Move the final word and arrow together. A very long word can
            still wrap inside the pair, with the arrow on its last line. */}
        <span className="inline-flex max-w-full items-end gap-1 align-bottom">
          <span className="min-w-0 wrap-anywhere group-hover:underline group-focus-visible:underline">
            {label.slice(lastWord)}
          </span>
          <span aria-hidden className="inline-flex h-lh shrink-0 items-center">
            <ArrowUpRight className="size-3.5 text-foreground-muted group-hover:text-primary group-focus-visible:text-primary" />
          </span>
        </span>
      </Link>
    </HintTip>
  );
}

function UncertainCheckedCue({ id }: { id: number }) {
  const cue = useRef<HTMLSpanElement>(null);
  const [observedAt, setObservedAt] = useState<string>();
  useEffect(() => {
    const node = cue.current;
    const read = window.nestor.jobFinder?.getApplicationDetails;
    if (!node || !read) return;
    // The list projects the note but omits the evidence date. Read the
    // full record only for visible checked rows, never the entire queue.
    let current = true;
    const load = () => {
      void read({ id })
        .then((details) => {
          if (current) setObservedAt(latestReceiptCheckAt(details));
        })
        .catch(() => {
          // A missing record leaves the undated cue intact.
        });
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries, self) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            self.disconnect();
            load();
          });
    if (observer) observer.observe(node);
    else load();
    return () => {
      current = false;
      observer?.disconnect();
    };
  }, [id]);
  return <span ref={cue}>{formatUncertainCheckedCue(observedAt)}</span>;
}

function ReceiptNote({ note, basis }: { note: string; basis: string | null }) {
  const text = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const element = text.current;
    if (!element || expanded) return;
    const measure = () => {
      if (element.clientWidth > 0)
        setClipped(element.scrollHeight > element.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [note, expanded, basis]);
  return (
    <div className="flex min-w-0 items-end gap-2 text-(length:--text-small) leading-5 text-foreground-soft">
      <HintTip content={basis}>
        <span
          className={cn("min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]", !expanded && "line-clamp-2")}
          ref={text}
        >
          {note}
        </span>
      </HintTip>
      {clipped ? (
        <Button
          aria-expanded={expanded}
          className="px-1"
          onClick={() => setExpanded(!expanded)}
          size="xs"
          variant="link"
        >
          {expanded ? "Less" : "More"}
        </Button>
      ) : null}
    </div>
  );
}

function Workbench(
  props: NeedsViewProps & {
    byApplication: boolean;
    workbench: ReturnType<typeof useTriage>;
  },
) {
  const ready = useApplicationNeeds("ready");
  const uncertain = useApplicationNeeds("uncertain");
  const queues = useAnsweredQueues(
    props.followUp.recipients,
    uncertain.rows,
    ready.rows,
  );
  const { opening, openReady } = useOpenReady();
  const pending = ready.loading || uncertain.loading;
  const failed = ready.error || uncertain.error;
  const hasOpenWorkbenchWork = props.workbench.triage
    ? workbenchWorkload(props.workbench.triage).cards > 0
    : false;
  return (
    <NeedsYouWorkbenchScreen
      workbench={props.workbench}
      key={props.byApplication ? "application" : "workbench"}
      byApplication={props.byApplication}
      // Every view counts continued applications the same way: roles already
      // listed under Check uncertain sends are not counted twice (T1).
      followUp={{ ...props.followUp, recipients: queues.progress }}
      applicationCount={
        pending || failed ? null : ready.rows.length + uncertain.rows.length
      }
      readyCount={pending || failed ? null : ready.rows.length}
      unconfirmedCount={pending || failed ? null : uncertain.rows.length}
      applicationIds={
        pending || failed
          ? null
          : [...ready.rows, ...uncertain.rows].map((row) => row.id)
      }
      onView={props.onView}
      applicationNeeds={
        pending || failed || ready.rows.length || uncertain.rows.length ? (
          <div className="grid min-w-0 gap-4">
            {failed ? (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 text-sm"
              >
                Couldn’t refresh applications. {failed}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void ready.refresh();
                    void uncertain.refresh();
                  }}
                >
                  Try again
                </Button>
              </div>
            ) : pending && (props.workbench.triage || props.workbench.error) ? (
              <LoadingPlaceholder>
                <p role="status" className="text-sm text-foreground-soft">
                  Checking applications…
                </p>
              </LoadingPlaceholder>
            ) : null}
            {uncertain.rows.length ? (
              <UncertainSendsCard
                compact={hasOpenWorkbenchWork}
                rows={queues.uncertain}
                answered={queues.shown}
                onRefresh={() => void uncertain.refresh()}
                onSettled={uncertain.remove}
              />
            ) : null}
            {ready.rows.length ? (
              <section
                aria-label="Ready for you to send"
                data-needs-group="ready"
                className="grid min-w-0 gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) p-4"
              >
                {/* The same heading role as Check uncertain sends (T2). */}
                <h2 className="text-sm font-medium text-foreground">
                  Ready to send{" "}
                  <CountFigure count={ready.rows.length} known slot="needs-you:ready" />
                </h2>
                <ul className="grid min-w-0 divide-y divide-(--surface-panel-border)">
                  {queues.ready.map((row) => (
                    <li
                      key={row.id}
                      data-ready-application-id={row.id}
                      data-answer-application={
                        queues.shown.has(row.id) ? row.id : undefined
                      }
                      className="flex min-w-0 flex-wrap items-center gap-2 py-2"
                    >
                      <div className="min-w-0 flex-1 basis-52 text-sm [overflow-wrap:anywhere]">
                        <SubmissionLink row={row} />
                        {queues.shown.has(row.id) ? (
                          <p className="font-medium" role="status">
                            Ready to review
                          </p>
                        ) : null}
                        {row.error ? (
                          <p className="text-xs text-foreground-soft">
                            {handoffText(row.error, null)}
                          </p>
                        ) : null}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        pending={opening === row.id}
                        disabled={opening !== null}
                        onClick={() => void openReady(row.id)}
                      >
                        Open form
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}

function UncertainSendsCard(props: {
  compact?: boolean;
  rows: readonly ApplicationRow[];
  answered: ReadonlySet<number>;
  onSettled: (id: number) => void;
  onRefresh: () => void;
}) {
  const { showToast } = useToast();
  // Each row tracks its own work. One shared busy flag locked every row,
  // navigation and Hide list while a single row was checked.
  // The value says which answer is being saved, so only that button spins.
  const [settlingIds, setSettlingIds] = useState<
    ReadonlyMap<number, boolean>
  >(() => new Map());
  const [checkingIds, setCheckingIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  // The same in-flight rows, readable from inside a running Check all loop.
  const inFlightRef = useRef<Set<number>>(new Set());
  const [checkingAll, setCheckingAll] = useState<{
    completed: number;
    total: number;
    stopping: boolean;
  } | null>(null);
  const [findings, setFindings] = useState<Readonly<Record<number, string>>>(
    {},
  );
  const [checkedUncertainIds, setCheckedUncertainIds] = useState<
    ReadonlySet<number>
  >(() => new Set());
  const stopAllRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAllRef.current = true;
    };
  }, []);
  const sendCount = props.rows.reduce(
    (total, row) => total + (row.uncertainSendCount ?? 1),
    0,
  );
  const [expanded, setExpanded] = useState(false);

  async function settle(id: number, sent: boolean) {
    const resolve =
      window.nestor.jobFinder?.resolveUncertainSend ??
      window.nestor.jobFinder?.reportApplicationSend;
    if (typeof resolve !== "function") {
      showToast({
        title: "Could not update this application right now.",
        tone: "warning",
      });
      return;
    }
    if (inFlightRef.current.has(id)) return;
    inFlightRef.current.add(id);
    setSettlingIds((prev) => new Map(prev).set(id, sent));
    try {
      const done = await resolve({ id, sent });
      if (done) {
        props.onSettled(id);
        // Move focus cleanly to the next unresolved uncertain row instead of
        // dropping focus to document.body after this row leaves the list.
        window.requestAnimationFrame(() => {
          const nextRowButton = document.querySelector<HTMLButtonElement>(
            `[data-uncertain-list] [data-uncertain-application-id]:not([data-uncertain-application-id="${id}"]) button:not([disabled])`,
          );
          nextRowButton?.focus({ preventScroll: true });
        });
        showToast({
          title: sent
            ? "Moved to Applied."
            : "Marked as not sent. Apply won't send it again by itself.",
          tone: "success",
          ...(!sent && typeof window.nestor.jobFinder?.retryApplication === "function"
            ? {
                action: {
                  label: "Apply again",
                  onClick: () => {
                    void window.nestor.jobFinder
                      .retryApplication({ id })
                      .then((queued) => {
                        showToast(
                          queued
                            ? {
                                title: "Queued to apply again.",
                                description: "Follow its progress in Applications.",
                              }
                            : {
                                title: "Could not queue a fresh attempt.",
                                tone: "warning",
                              },
                        );
                      })
                      .catch((error: unknown) =>
                        showToast(failureToast(error, "retry this application")),
                      );
                  },
                },
              }
            : {}),
        });
      } else {
        showToast({
          title:
            "This application had already moved on. Check it in Applications.",
          tone: "warning",
        });
      }
      props.onRefresh();
    } catch (error) {
      showToast(failureToast(error, "update this application"));
    } finally {
      inFlightRef.current.delete(id);
      if (mountedRef.current) {
        setSettlingIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
      }
    }
  }

  async function checkOneWithAi(
    id: number,
    options: { silentToast?: boolean } = {},
  ): Promise<
    "submitted" | "not_submitted" | "uncertain" | "skipped" | "error"
  > {
    const check = window.nestor.jobFinder?.checkUncertainSend;
    if (typeof check !== "function") {
      if (!options.silentToast) {
        showToast({
          title: "Could not check this application right now.",
          tone: "warning",
        });
      }
      return "error";
    }
    if (inFlightRef.current.has(id)) return "skipped";
    inFlightRef.current.add(id);
    setCheckingIds((prev) => new Set(prev).add(id));
    try {
      const result = await check({ id });
      if (!result.checked) {
        if (!options.silentToast) {
          showToast({
            title: result.summary
              ? "Couldn’t finish the receipt check."
              : "This application had already moved on. Check it in Applications.",
            ...(result.summary ? { description: result.summary } : {}),
            tone: "warning",
          });
        }
        props.onRefresh();
        return result.summary ? "error" : "skipped";
      }
      if (result.outcome === "submitted") {
        props.onSettled(id);
        if (mountedRef.current) {
          setFindings((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          });
          setCheckedUncertainIds((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }
        if (!options.silentToast) {
          showToast({
            title: "Confirmed sent — moved to Applied.",
            ...(result.summary ? { description: result.summary } : {}),
            tone: "success",
          });
        }
        props.onRefresh();
        return "submitted";
      }
      if (result.outcome === "not_submitted") {
        props.onSettled(id);
        if (mountedRef.current) {
          setFindings((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          });
          setCheckedUncertainIds((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }
        if (!options.silentToast) {
          showToast({
            title: "Confirmed not sent.",
            ...(result.summary ? { description: result.summary } : {}),
            tone: "success",
          });
        }
        props.onRefresh();
        return "not_submitted";
      }
      if (mountedRef.current) {
        setCheckedUncertainIds((prev) => new Set(prev).add(id));
        if (result.summary) {
          setFindings((prev) => ({ ...prev, [id]: result.summary! }));
        }
      }
      if (!options.silentToast) {
        showToast({
          title: "Still uncertain after checking.",
          description:
            result.summary ??
            "Check your email or the employer site, then mark it below.",
          tone: "warning",
        });
      }
      props.onRefresh();
      return "uncertain";
    } catch (error) {
      if (!options.silentToast) {
        showToast(failureToast(error, "check this application"));
      }
      return "error";
    } finally {
      inFlightRef.current.delete(id);
      if (mountedRef.current) {
        setCheckingIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  }

  async function checkAllWithAi(onlyUnchecked = false) {
    const check = window.nestor.jobFinder?.checkUncertainSend;
    if (typeof check !== "function") {
      showToast({
        title: "Could not check uncertain sends right now.",
        tone: "warning",
      });
      return;
    }
    // Rows already being checked or marked on their own are left to finish.
    const targets = props.rows.filter(
      (row) =>
        !inFlightRef.current.has(row.id) &&
        (!onlyUnchecked || !isAiCheckedUnclear(row)),
    );
    if (targets.length === 0) return;
    stopAllRef.current = false;
    setCheckingAll({ completed: 0, total: targets.length, stopping: false });
    let confirmedSent = 0;
    let confirmedNotSent = 0;
    let stillUncertain = 0;
    let failed = 0;
    let completed = 0;
    try {
      for (const row of targets) {
        if (stopAllRef.current || !mountedRef.current) break;
        const outcome = await checkOneWithAi(row.id, { silentToast: true });
        completed += 1;
        if (outcome === "submitted") confirmedSent += 1;
        else if (outcome === "not_submitted") confirmedNotSent += 1;
        else if (outcome === "uncertain") stillUncertain += 1;
        else if (outcome === "error") failed += 1;
        if (mountedRef.current) {
          setCheckingAll((prev) => (prev ? { ...prev, completed } : null));
        }
      }
      if (!mountedRef.current) return;
      const parts = summarizeBatchReceiptCheck({
        confirmedSent,
        confirmedNotSent,
        stillUncertain,
        failed,
      });
      showToast({
        title: stopAllRef.current
          ? `Stopped after checking ${completed} of ${targets.length} applications.`
          : `Checked ${plural(completed, "application", "applications")}.`,
        ...(parts.length > 0 ? { description: parts.join(" · ") } : {}),
        tone:
          stillUncertain > 0 || failed > 0 || stopAllRef.current
            ? "warning"
            : "success",
      });
    } finally {
      if (mountedRef.current) setCheckingAll(null);
    }
  }

  const isAiCheckedUnclear = (row: ApplicationRow) =>
    isUncertainRowAiChecked(row, checkedUncertainIds, findings);
  const unchecked = props.rows.filter((row) => !isAiCheckedUnclear(row));
  const uncheckedCount = unchecked.length;
  const remaining = unchecked.some((row) => (row.uncertainSendCount ?? 1) > 1)
    ? `unconfirmed sends for the ${plural(uncheckedCount, "application", "applications")}`
    : `the ${plural(uncheckedCount, "unconfirmed send", "unconfirmed sends")}`;
  const checkAllHint = "Re-checks every unconfirmed send in this list, including ones already checked. Never resends.";
  const allAiCheckedUnclear =
    props.rows.length > 0 && uncheckedCount === 0;
  const hasMixedCheckedState =
    uncheckedCount > 0 && uncheckedCount < props.rows.length;
  const showList = !props.compact || expanded;
  return (
    <section
      aria-label="Check uncertain sends"
      className={cn(
        "grid rounded-(--radius-panel) border border-(--surface-panel-border) px-3",
        showList ? "gap-2 py-2.5" : "py-2",
      )}
      data-needs-group="uncertain"
      data-needs-uncertain
      data-needs-uncertain-compact={!showList ? "true" : undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className={
            showList
              ? "grid min-w-0 flex-1 gap-0.5"
              : "flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5"
          }
        >
          <h2 className="text-sm font-medium text-foreground tabular-nums">
            Check uncertain sends{" "}
            <CountFigure count={sendCount} known slot="needs-you:uncertain" />
            {sendCount !== props.rows.length
              ? ` across ${plural(props.rows.length, "application", "applications")}`
              : null}
          </h2>
          {showList ? (
            <p className="text-(length:--text-small) leading-5 text-foreground-soft">
              Ask AI to look for a receipt, or mark what you verified. Each
              answer covers all unconfirmed sends for that application. Checking
              won’t send it again.
            </p>
          ) : (
            <p className="text-(length:--text-small) leading-5 text-foreground-soft">
              Checking won’t send again.
            </p>
          )}
        </div>
        {props.compact ? (
          <Button
            aria-expanded={showList}
            size="toolbar"
            variant="ghost"
            onClick={() => setExpanded(!expanded)}
          >
            {showList ? "Hide list" : "Show list"}
          </Button>
        ) : null}
        {checkingAll || (showList && props.rows.length > 1) ? (
          <div className="flex shrink-0 items-center gap-2">
            {checkingAll ? (
              <>
                <span
                  className="text-xs text-foreground-soft tabular-nums"
                  role="status"
                >
                  {checkingAll.stopping
                    ? `Stopping (${checkingAll.completed}/${checkingAll.total})…`
                    : `Checking ${Math.min(checkingAll.completed + 1, checkingAll.total)} of ${checkingAll.total}…`}
                </span>
                <Button
                  disabled={checkingAll.stopping}
                  onClick={() => {
                    stopAllRef.current = true;
                    setCheckingAll((prev) =>
                      prev ? { ...prev, stopping: true } : null,
                    );
                  }}
                  size="toolbar"
                  variant="ghost"
                >
                  Stop
                </Button>
              </>
            ) : hasMixedCheckedState ? (
              <>
                <HintTip content={`Checks only ${remaining} AI hasn’t checked yet. Never resends.`}>
                  <Button
                    onClick={() => void checkAllWithAi(true)}
                    size="toolbar"
                    className="tabular-nums"
                    variant="outline"
                  >
                    <Sparkles aria-hidden />
                    {`Check remaining (${uncheckedCount.toLocaleString()})`}
                  </Button>
                </HintTip>
                <HintTip content={checkAllHint}>
                  <Button
                    onClick={() => void checkAllWithAi(false)}
                    size="toolbar"
                    variant="ghost"
                  >
                    Check all
                  </Button>
                </HintTip>
              </>
            ) : (
              <HintTip content={allAiCheckedUnclear ? checkAllHint : "Checks every unconfirmed send in this list. Never resends."}>
                <Button
                  onClick={() => void checkAllWithAi(false)}
                  size="toolbar"
                  variant={allAiCheckedUnclear ? "ghost" : "outline"}
                >
                  <Sparkles aria-hidden />
                  Check all with AI
                </Button>
              </HintTip>
            )}
          </div>
        ) : null}
      </div>
      {showList ? (
      <ul
        className="m-0 flex list-none flex-col divide-y divide-(--surface-panel-border) border-t border-(--surface-panel-border) pt-2 p-0"
        data-uncertain-list
      >
        {props.rows.map((row) => {
          const settlingSent = settlingIds.get(row.id);
          const rowChecking = checkingIds.has(row.id);
          const rowLocked = rowChecking || settlingSent !== undefined;
          const note = findings[row.id] ||
            (!row.receiptCheckInterruption ? row.receiptCheckNote : null);
          const aiAlreadyChecked = isAiCheckedUnclear(row);
          const checkDescription = unclearReceiptCheck(
            row.receiptCheck,
            row.receiptCheckInterruption,
          );
          return (
            <li
              key={row.id}
              className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0"
              data-uncertain-application-id={row.id}
              data-answer-application={
                props.answered.has(row.id) ? row.id : undefined
              }
            >
              <div className="grid min-w-0 gap-0.5">
                <SubmissionLink row={row} />
                {row.uncertainSendCount || aiAlreadyChecked ? (
                  <span className="text-xs text-foreground-soft tabular-nums">
                    {row.uncertainSendCount ? (
                      <>
                        {row.state === "closed"
                          ? "Posting closed · "
                          : row.state === "stopped" ? "Stopped · " : ""}
                        {plural(
                          row.uncertainSendCount,
                          "unconfirmed send",
                          "unconfirmed sends",
                        )}
                        {aiAlreadyChecked ? " · " : null}
                      </>
                    ) : null}
                    {aiAlreadyChecked ? (
                      <UncertainCheckedCue id={row.id} key={row.updatedAt} />
                    ) : null}
                  </span>
                ) : null}
              </div>
              <div
                className="flex min-w-0 flex-wrap items-center justify-end gap-2"
                data-uncertain-actions
              >
                <HintTip
                  content={aiAlreadyChecked
                    ? "Already checked · run receipt check again"
                    : "Looks for a receipt on the posting and in your mailbox. Never resends."}
                >
                  <Button
                    className={cn(aiAlreadyChecked && "text-foreground-muted")}
                    data-ai-check-demoted={aiAlreadyChecked ? "true" : undefined}
                    disabled={rowLocked}
                    onClick={() => void checkOneWithAi(row.id)}
                    pending={rowChecking}
                    size="toolbar"
                    variant="ghost"
                  >
                    <Sparkles aria-hidden />
                    Check with AI
                  </Button>
                </HintTip>
                <div className="inline-flex h-8" role="group" aria-label="Mark all unconfirmed sends for this application">
                  <HintTip content="Mark every unconfirmed send for this application as sent.">
                    <Button
                      className="rounded-r-none focus-visible:z-10"
                      disabled={rowLocked}
                      onClick={() => void settle(row.id, true)}
                      pending={settlingSent === true}
                      size="toolbar"
                      variant="outline"
                    >
                      Sent
                    </Button>
                  </HintTip>
                  <HintTip content="Mark every unconfirmed send for this application as not sent. Apply won’t retry automatically.">
                    <Button
                      className="rounded-l-none border-l-0"
                      disabled={rowLocked}
                      onClick={() => void settle(row.id, false)}
                      pending={settlingSent === false}
                      size="toolbar"
                      variant="outline"
                    >
                      Not sent
                    </Button>
                  </HintTip>
                </div>
              </div>
              <div className="col-span-full min-w-0 empty:hidden">
                {note ? (
                  <ReceiptNote basis={checkDescription} note={note} />
                ) : checkDescription ? (
                  <span className="text-(length:--text-small) leading-5 text-foreground-soft [overflow-wrap:anywhere]">
                    {checkDescription}
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      ) : null}
    </section>
  );
}

/** A group's heading row: what the group is, how many, and its one action. */
function GroupHeader(props: {
  inList?: boolean;
  label: React.ReactNode;
  group: string;
  open?: boolean;
  onToggle?: () => void;
  action?: { label: string; onClick: () => void } | null;
}) {
  const Wrapper = props.inList ? "li" : "div";
  return (
    <Wrapper
      className="flex min-h-10 items-center gap-2 border-b border-(--surface-panel-border) py-1.5 pr-3 pl-4"
      data-needs-group={props.group}
    >
      {props.onToggle ? (
        <button
          aria-expanded={props.open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-(length:--text-small) font-medium text-foreground"
          onClick={props.onToggle}
          type="button"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-4 shrink-0 transition-transform",
              props.open && "rotate-90",
            )}
          />
          <span className="truncate">{props.label}</span>
        </button>
      ) : (
        <h3 className="min-w-0 flex-1 truncate text-(length:--text-small) font-medium text-foreground">
          {props.label}
        </h3>
      )}
      {props.action ? (
        <Button onClick={props.action.onClick} size="toolbar" variant="outline">
          {props.action.label}
        </Button>
      ) : null}
    </Wrapper>
  );
}

/**
 * Needs you opens on the workbench. A link to one kind or employer, an
 * Assistant view, or `?view=list` opens the full list of items.
 */
/** The empty list's note on what still waits above it, in plain words. */
export function describeWaitingAbove(above: {
  aiAccount: boolean;
  siteSetup: boolean;
  uncertain: boolean;
}): string {
  const later =
    "Questions from forms and site sign-ins also wait here when they come up.";
  if (above.uncertain && !above.aiAccount && !above.siteSetup)
    return `Check the uncertain sends above. ${later}`;
  const parts = [
    above.aiAccount ? "your AI account" : null,
    above.siteSetup ? "job site setup" : null,
    above.uncertain ? "uncertain sends" : null,
  ].filter((part): part is string => part !== null);
  if (!parts.length)
    return "When a form asks something your profile cannot answer, or a site needs you to sign in, it waits here. Applications keep running meanwhile.";
  const listed =
    parts.length === 1
      ? parts[0]!
      : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}`;
  return `${listed.charAt(0).toUpperCase()}${listed.slice(1)}, above, ${parts.length > 1 ? "are the only things" : "is the only thing"} waiting on you. ${later}`;
}

export function NeedsYouScreen() {
  const [recent, setRecent] = useState<AnswerRecipient[]>([]);
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("view");
  const list =
    view === "list" ||
    (view !== "workbench" &&
      view !== "application" &&
      ["kind", "employer", "needs"].some((key) => searchParams.has(key)));
  const workbench = useTriage(list);
  const { progress, refresh } = workbench;
  // Show the reply right away, including a partial answer which hasn't
  // queued a run. Once queued, SQLite owns its lifetime, including Undo.
  useEffect(() => {
    if (!progress.length || !recent.length) return;
    const persisted = new Set(progress.map((role) => role.id));
    const remaining = recent.filter((role) => !persisted.has(role.id));
    if (remaining.length !== recent.length) setRecent(remaining);
  }, [progress, recent]);
  const recipients = useMemo(() => {
    if (!recent.length) return progress;
    const persisted = new Set(progress.map((role) => role.id));
    const partial = recent.filter((role) => !persisted.has(role.id));
    return partial.length ? [...partial, ...progress] : progress;
  }, [recent, progress]);
  const dismiss = (shown: readonly AnswerRecipient[]) => {
    // The first frame after saving can precede the workbench refresh.
    // Dismiss only these updates, never a separate Review or receipt card.
    const hide = async () => {
      const missing = new Set(
        shown.filter((r) => !r.progressId).map((r) => r.id),
      );
      const progressIds = shown.flatMap((r) =>
        r.progressId ? [r.progressId] : [],
      );
      if (missing.size) {
        for (const row of await runTriage("answer_progress", {}))
          if (missing.has(row.id)) progressIds.push(row.progressId);
      }
      if (progressIds.length)
        await runTriage("dismiss_answer_progress", { progressIds });
      setRecent((current) => current.filter((role) => !shown.includes(role)));
      await refresh();
    };
    void hide().catch((reason: unknown) =>
      showToast(failureToast(reason, "dismiss application progress")),
    );
  };
  // Partial answers have no durable queue row. A delayed Undo must remove
  // only its own preview, even when two saves were for the same role.
  const recentEdit = useRef<number | null>(null);
  // The answer each Undo would withdraw, to name it on any form that keeps it.
  const answeredBy = useRef(
    new Map<number, { answered: AnsweredWith; ids: number[] }>(),
  );
  const [retained, setRetained] = useState<RetainedAnswer | null>(null);
  const setRecipients = useCallback<AnswerFollowUp["setRecipients"]>(
    (roles, undoId, answered) => {
      recentEdit.current = undoId;
      setRecent(roles);
      if (undoId && answered)
        answeredBy.current.set(undoId, {
          answered,
          ids: roles.map((role) => role.id),
        });
    },
    [],
  );
  const onUndo = useCallback<NonNullable<AnswerFollowUp["onUndo"]>>(
    (undoId, outcome) => {
      if ((outcome?.changed ?? 1) > 0 && recentEdit.current === undoId)
        setRecent([]);
      const source = answeredBy.current.get(undoId);
      answeredBy.current.delete(undoId);
      if (outcome?.alreadyResumed && source)
        setRetained({
          ...source.answered,
          undoId,
          applicationIds: new Set(source.ids),
        });
    },
    [],
  );
  const dismissAll = (shown: readonly AnswerRecipient[]) => {
    if (retained && shown.some((role) => retained.applicationIds.has(role.id)))
      setRetained(null);
    dismiss(shown);
  };
  const followUp = {
    recipients,
    setRecipients,
    dismiss: dismissAll,
    onUndo,
    retained,
  };
  const onView = useCallback(
    (next: NeedsYouView) =>
      setSearchParams(
        next === "workbench" ? {} : new URLSearchParams({ view: next }),
      ),
    [setSearchParams],
  );
  return list ? (
    <NeedsYouList onView={onView} followUp={followUp} workbench={workbench} />
  ) : (
    <Workbench
      workbench={workbench}
      byApplication={view === "application"}
      onView={onView}
      followUp={followUp}
    />
  );
}

function NeedsYouList(
  props: NeedsViewProps & { workbench: ReturnType<typeof useTriage> },
) {
  const {
    checkingProgress,
    refreshAfterAnswer,
    error: progressError,
  } = props.workbench;
  const { recipients, setRecipients } = props.followUp;
  const { showToast } = useToast();
  const [tab, setTab] = useState<"tasks" | "saved">("tasks");
  const [searchParams, setRouteParams] = useSearchParams();
  // Clearing a filter keeps the list open (it no longer opens on the workbench).
  const setSearchParams = useCallback(
    (
      update: (previous: URLSearchParams) => URLSearchParams,
      options?: { replace?: boolean },
    ) =>
      setRouteParams((previous) => {
        const next = update(previous);
        next.set("view", "list");
        return next;
      }, options),
    [setRouteParams],
  );
  const requestedKind = searchParams.get("kind");
  const kind =
    requestedKind && requestedKind in KIND_FILTER_LABEL
      ? (requestedKind as NeedsYouKind)
      : null;
  const employer = searchParams.get("employer")?.trim() ?? "";
  const setEmployerFilter = useCallback(
    (nextEmployer: string) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          const trimmed = nextEmployer.trim();
          if (trimmed) next.set("employer", trimmed);
          else next.delete("employer");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const [text, setText] = useState("");
  const [activeId, setActiveId] = useState<number | null>(null);
  // A filled form picked from "Ready to send" (its application id). While
  // set, the details pane shows that application, not a Needs you item.
  const [readyId, setReadyId] = useState<number | null>(null);
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const navigateTo = useNavigate();
  const pinned = useRef<number | null>(null);
  // Undo can return to the answered question after automatic advancement.
  // Leave the person where they are once they choose or edit something else.
  const returnToAnswer = useRef<AnswerReceipt | null>(null);
  const snapshot = useNeedsYouCounts();
  const accountNeeds = useAiAccountNeeds();
  // Job site setup steps: one item each, apart from tasks and applications.
  const siteSteps = useSiteProfileSteps();
  const standalone = accountNeeds.length + siteSteps.length;
  // Until the counts are read they are unknown ("–"), never 0.
  const countsKnown = snapshot !== null;
  const refreshed = useStoreList<
    Item,
    NeedsYouCounts,
    {
      employerSummaries?: EmployerNeedsYouSummary[] | undefined;
      publishCounts?: () => void;
    }
  >({
    key: JSON.stringify([tab, text, kind, employer]),
    emptyCounts: EMPTY_COUNTS,
    pauseUpdates: editing,
    refreshOn: (change) => change.cause === "application",
    load: async ({ cursor, limit }) => {
      const after = cursor ? Number(cursor) : 0;
      if (tab === "tasks") {
        const publishCounts = beginNeedsYouPage();
        const page = await window.nestor.needsYou.run("list_needs_you", {
          after,
          limit,
          text,
          kind,
          ...(employer ? { employer } : {}),
          group: "applications",
        });
        return {
          ...page,
          publishCounts: () => publishCounts(page.counts),
          nextCursor: page.nextCursor === null ? null : String(page.nextCursor),
        };
      }
      const page = await window.nestor.needsYou.run("list_form_answers", {
        after,
        limit,
        text,
      });
      return {
        ...page,
        counts: EMPTY_COUNTS,
        employerSummaries: [],
        nextCursor: page.nextCursor === null ? null : String(page.nextCursor),
      };
    },
  });
  // Keep the outgoing row and editor together until the incoming editor
  // has read its draft. Undo may arrive before Save has finished advancing.
  const [pending, setPending] = useState<{
    before: typeof refreshed;
    id: number;
  } | null>(null);
  const [editor, setEditor] = useState(0);
  const list = pending?.before ?? refreshed;
  // Publishing in the IPC callback wakes the sidebar and summary before
  // React can show the rows, including while Undo prepares a restored draft.
  useLayoutEffect(() => list.publishCounts?.(), [list.publishCounts]);
  const counts = pending?.before.counts ?? snapshot ?? EMPTY_COUNTS;
  const undoable = useUndoableAction(list.refresh);
  const refreshAnswer = useCallback(() => {
    void refreshAfterAnswer();
    return list.refresh();
  }, [list.refresh, refreshAfterAnswer]);
  // A success toast in the header must not precede the rows it describes.
  // A slow read must not keep the Undo action away from the person either.
  const receipts = useRef<ToastInput[]>([]);
  const [receiptVersion, setReceiptVersion] = useState(0);
  const mounted = useRef(false);
  const deliver = useCallback(() => {
    for (const receipt of receipts.current.splice(0)) showToast(receipt);
  }, [showToast]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      deliver();
    };
  }, [deliver]);
  const announce = useCallback((receipt: ToastInput) => {
    if (!mounted.current) return showToast(receipt);
    receipts.current.push(receipt);
    setReceiptVersion((value) => value + 1);
  }, [showToast]);
  useLayoutEffect(() => {
    if (!receipts.current.length) return;
    if (!pending && !checkingProgress) return deliver();
    const timer = setTimeout(deliver, HOLD_MS);
    return () => clearTimeout(timer);
  }, [pending, checkingProgress, receiptVersion, deliver]);
  const answerUndoable = useUndoableAction(refreshAnswer, props.followUp.onUndo, announce);
  // Answers kept to one employer or role: listed with saved answers, never
  // mixed into the every-site or one-site ones.
  const employerAnswers = useEmployerAnswers(
    tab === "saved" ? text : null,
    employer,
  );
  const employerAnswerRows = splitEmployerAnswers(employerAnswers.rows);
  const employerSummaries = list.employerSummaries ?? [];
  // A list read that lands while the counts are still unknown reads them
  // again too, so a recovered list never sits under "–" tabs.
  useEffect(() => {
    if (list.countsKnown && !countsKnown) void refreshNeedsYouCounts();
  }, [list.countsKnown, list.rows, countsKnown]);
  // Sign-ins for job sites search could not read, after the items holding
  // up applications; sites on one host merge into one row.
  const sites = useStoreList<NeedsYouTask, NeedsYouCounts>({
    key: JSON.stringify([tab, text, kind, employer, "sites"]),
    emptyCounts: EMPTY_COUNTS,
    pauseUpdates: editing,
    refreshOn: (change) => change.cause === "application",
    load: async ({ cursor, limit }) => {
      if (tab !== "tasks" || employer)
        return {
          rows: [],
          nextCursor: null,
          total: 0,
          totalCapped: false,
          counts: EMPTY_COUNTS,
        };
      const page = await window.nestor.needsYou.run("list_needs_you", {
        after: cursor ? Number(cursor) : 0,
        limit,
        text,
        kind,
        group: "sites",
      });
      return {
        ...page,
        nextCursor: page.nextCursor === null ? null : String(page.nextCursor),
      };
    },
  });
  const siteRows = useMemo(
    () => (tab === "tasks" ? mergeSites(sites.rows) : []),
    [tab, sites.rows],
  );
  const [sitesExpanded, setSitesExpanded] = useState<boolean | null>(null);
  const appsLoaded = !list.loading && list.nextCursor === null;
  const sitesOpen = sitesExpanded ?? (appsLoaded && list.rows.length === 0);
  const showSites = tab === "tasks" && appsLoaded && sitesOpen;
  const rows: readonly Item[] = useMemo(
    () => (showSites ? [...list.rows, ...siteRows] : list.rows),
    [showSites, list.rows, siteRows],
  );
  // Site sign-ins are counted as the list shows them and Work through takes
  // them, one row per site, so every site page is read even while the group
  // is folded (one page holds 50 sign-ins; a site with 51 would otherwise
  // count as two rows, or the raw 51). Until then the count is the raw one
  // and a selection that covers it says "Counting…".
  const sitesPending =
    tab === "tasks" && sites.nextCursor !== null && sites.error === null;
  // A later site page that failed leaves the count unknown, not raw: the
  // reading stops (it would fail again by itself), a selection covering the
  // sites says it couldn't count, and Work through waits for Try again.
  const sitesFailed =
    tab === "tasks" && sites.nextCursor !== null && sites.error !== null;
  const sitesUnresolved = sitesPending || sitesFailed;
  const { loadMore: loadMoreSites } = sites;
  useEffect(() => {
    if (sitesPending && !sites.loading) void loadMoreSites();
  }, [sitesPending, sites.loading, sites.rows, loadMoreSites]);
  const siteCount = sites.nextCursor === null ? siteRows.length : sites.total;
  const ready = useApplicationNeeds("ready");
  const uncertain = useApplicationNeeds("uncertain");
  const { walk, checks } = useWorkThrough();
  const walkItem = currentWorkItem(walk);
  const walkThroughState = useRef(walk);
  walkThroughState.current = walk;
  useEffect(() => {
    setActiveId(null);
    setReadyId(null);
    setSelection(clearSelected);
    setEditing(false);
    setCreating(false);
    setSitesExpanded(null);
    pinned.current = null;
    returnToAnswer.current = null;
    setPending(null);
  }, [tab, text, kind, employer]);
  useEffect(() => {
    if (editing || creating) {
      returnToAnswer.current = null;
      setPending(null);
    }
  }, [editing, creating]);
  useEffect(() => {
    if (
      pinned.current !== null &&
      pinned.current === activeId &&
      !rows.some((row) => row.id === activeId)
    )
      return;
    pinned.current = null;
    if (
      !creating &&
      !editing &&
      !list.loading &&
      (activeId === null || !rows.some((row) => row.id === activeId))
    )
      setActiveId(rows[0]?.id ?? null);
  }, [activeId, creating, editing, list.loading, rows]);

  // Stacked beside a docked assistant, an item opens as a sheet over the
  // list instead of below it on a scrolling page.
  const sheet = useDetailSheet();
  const activate = useCallback((id: number) => {
    returnToAnswer.current = null;
    setPending(null);
    setEditing(false);
    setReadyId(null);
    setActiveId(id);
    pinned.current = null;
    setCreating(false);
  }, []);
  const openRow = useCallback(
    (id: number) => {
      activate(id);
      sheet.openIfStacked();
    },
    [activate, sheet.openIfStacked],
  );
  useAssistantNeedsView(searchParams.get("needs"), {
    requestId: useLocation().key,
    canApply: !editing,
    current: { tab, text, kind },
    setSelection,
    setFocus: (id) => {
      openRow(id);
      pinned.current = id;
    },
    applyView: (view) => {
      if (view.tab !== undefined) setTab(view.tab);
      if (view.text !== undefined) setText(view.text);
      if (view.kind !== undefined && view.kind !== kind)
        setSearchParams(
          (previous) => {
            const next = new URLSearchParams(previous);
            if (view.kind) next.set("kind", view.kind);
            else next.delete("kind");
            return next;
          },
          { replace: true },
        );
    },
  });
  // A walk's question opens in the detail pane; its sites open in the browser.
  const walkTaskId =
    walkItem?.kind === "task" && !walk?.paused ? walkItem.id : null;
  useEffect(() => {
    if (walkTaskId === null) return;
    openRow(walkTaskId);
    pinned.current = walkTaskId;
  }, [walkTaskId, openRow]);
  const toggle = (id: number, shift: boolean) =>
    setSelection((value) => toggleSelection(value, id, shift, rows));
  const resolvedSelection = useNeedsSelection({
    selection,
    setSelection,
    rows,
    loading: list.loading,
    tab,
    text,
    kind,
    employer,
  });
  const visibleSelection = resolvedSelection.selection;
  // Counted the way the list shows them (and Work through takes them): the
  // sign-ins of one site are one row once every site is read.
  const total = list.total + (tab === "tasks" ? siteCount : 0);
  const selectedCount = countSelected(visibleSelection, total);
  const missing = useCallback((id: number) => {
    if (pinned.current === id) pinned.current = null;
    setActiveId((current) => (current === id ? null : current));
  }, []);
  const active =
    rows.find((row) => row.id === activeId) ??
    siteRows.find((row) => row.id === activeId);
  const site = active && isSite(active) ? active : undefined;
  useListKeys({
    rows,
    activeId,
    setActiveId: activate,
    toggle,
    selectAll: () =>
      setSelection((current) =>
        stepSelectAll(
          current,
          latest.current.rows,
          latest.current.list.nextCursor === null &&
            !latest.current.list.totalCapped &&
            latest.current.rows.length >= latest.current.total,
        ),
      ),
    clearSelection: () => setSelection(NO_SELECTION),
    loadMore: () =>
      void (list.nextCursor !== null || !showSites
        ? list.loadMore()
        : sites.loadMore()),
    filterSelector: "#needs-you-filter",
  });
  const currentList = {
    list,
    rows,
    selection: visibleSelection,
    activeId: readyId === null && !creating ? activeId : null,
    tab,
    total,
  };
  const latest = useRef(currentList);
  latest.current = currentList;
  const resolved = useCallback(
    (id: number, message: string, answer?: AnswerReceipt) => {
      if (answer)
        setRecipients(
          answer.result.recipients ?? answer.roles,
          answer.result.undoId,
          answer.answered,
        );
      const { list, rows, selection, activeId, tab } = latest.current;
      const next =
        rows.find((row) => row.id !== id && isSelected(selection, row.id)) ??
        rows.find((row) => row.id > id) ??
        rows.find((row) => row.id !== id);
      if (tab === "tasks") list.removeRows((value) => value === id);
      // A walk on this question moves on to its own next item.
      const walking = currentWorkItem(walkThroughState.current)?.id === id;
      if (walking) workThrough.finished(id);
      if (tab === "tasks" && activeId === id) {
        returnToAnswer.current = answer && !walking ? answer : null;
        if (answer && !walking && next && !isSite(next))
          setPending({ before: list, id: next.id });
        else if (!walking) setActiveId(next?.id ?? null);
        setEditing(false);
      }
      if (tab === "tasks")
        setSelection((value) =>
          value.all
            ? value
            : {
                ...value,
                ids: new Set([...value.ids].filter((value) => value !== id)),
              },
        );
      if (answer) {
        void answerUndoable(
          answer.result,
          () => ({ title: message, description: answer.description }),
          () => {
            if (returnToAnswer.current !== answer) return;
            returnToAnswer.current = null;
            setPending({ before: latest.current.list, id });
          },
        );
      } else {
        showToast({ title: message, tone: "success" });
        void list.refresh();
      }
    },
    [showToast, setRecipients, answerUndoable],
  );
  async function forget(ids: number[], everything = false) {
    const { forgotten } = await window.nestor.needsYou.run(
      "forget_form_answers",
      everything ? { filter: { text }, except: [...selection.ids] } : { ids },
    );
    const gone = new Set(ids);
    list.removeRows((id) => gone.has(id));
    setActiveId(null);
    setSelection(NO_SELECTION);
    setEditing(false);
    showToast({
      title: `Forgot ${plural(forgotten, "saved answer", "saved answers")}`,
      tone: "success",
    });
    void list.refresh();
  }
  // "Work through N" starts exactly the N selected items: every one the
  // filter matches (less the ones left out) when all are selected, and
  // ticked items that are not on a loaded page, read from the store first.
  // A failed read starts nothing and says so beside the button.
  const [workError, setWorkError] = useState<string | null>(null);
  const [resolvingWork, setResolvingWork] = useState(false);
  useEffect(() => setWorkError(null), [selection]);
  async function startWork() {
    const loaded = [...list.rows, ...siteRows];
    const shown = new Set(loaded.map((row) => row.id));
    const complete =
      !selection.all && [...selection.ids].every((id) => shown.has(id));
    setWorkError(null);
    let rows: readonly Item[] = loaded;
    if (!complete) {
      setResolvingWork(true);
      try {
        rows = await readEveryMatchingTask({ text, kind, employer });
      } catch (error) {
        setWorkError(
          describeFailure(error, { action: "read every selected item" })
            .userMessage,
        );
        return;
      } finally {
        setResolvingWork(false);
      }
    }
    const items = rows
      .filter((row) => isSelected(selection, row.id))
      .map((row) => toWorkItem(row as NeedsYouTask | SiteRow));
    setSelection(NO_SELECTION);
    workThrough.start(items);
  }
  const totalTasks = countOpenNeedsYouTasks(counts);
  const applicationCount =
    ready.loading || uncertain.loading || ready.error || uncertain.error
      ? counts.applicationActions
      : ready.rows.length + uncertain.rows.length;
  const allItems = totalTasks + standalone + (applicationCount ?? 0);
  const allItemsKnown = countsKnown && applicationCount !== undefined;
  // The Workbench and the badge count cards: a question one answer covers
  // is one, however many items in this list it links.
  const workload = needsYouWorkload(counts);
  const workbenchCount =
    workload.cards +
    standalone +
    (applicationCount ?? 0);
  const headerDescription =
    allItemsKnown && workbenchCount > 0
      ? [
          `${workbenchCount.toLocaleString()} waiting for you`,
          allItems > workbenchCount
            ? `${allItems.toLocaleString()} individual items`
            : null,
          workload.blocked
            ? `holding up ${workload.blocked.toLocaleString()} ${workload.blocked === 1 ? "application" : "applications"}`
            : null,
          workload.parked
            ? `${workload.parked.toLocaleString()} parked for later`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : workload.parked
        ? `Nothing waiting for you · ${workload.parked.toLocaleString()} parked for later`
        : "Answer questions, finish browser steps and review applications.";
  const { openReady } = useOpenReady();
  const [visibleReadyRows, visibleUncertainRows] = useMemo(() => {
    if (!employer) return [ready.rows, uncertain.rows] as const;
    const employerFilterKey = normalizeEmployerKey(employer);
    const matches = (row: ApplicationRow) => {
      const trimmed = row.company?.trim() ?? "";
      if (!trimmed) return false;
      if (trimmed.toLowerCase() === employer.toLowerCase()) return true;
      return Boolean(
        employerFilterKey &&
        normalizeEmployerKey(trimmed) === employerFilterKey,
      );
    };
    return [
      ready.rows.filter(matches),
      uncertain.rows.filter(matches),
    ] as const;
  }, [ready.rows, uncertain.rows, employer]);
  // Here the ready list selects a side pane. Keep its direct review shortcut.
  const queues = useAnsweredQueues(recipients, visibleUncertainRows);
  const showProgress =
    tab === "tasks" && !!window.nestor.jobFinder?.applicationsForJobs;
  const progress = useAnswerProgress(
    showProgress && !checkingProgress && !progressError
      ? queues.progress
      : null,
  );
  const pendingProgress =
    showProgress &&
    !progressError &&
    (checkingProgress ||
      (queues.progress.length > 0 && progress.rows === undefined));
  // A form that was sent or stopped leaves the list, and its details with it.
  const readyRow =
    tab === "tasks" && readyId !== null
      ? visibleReadyRows.find((row) => row.id === readyId)
      : undefined;
  const selectReady = (id: number) => {
    returnToAnswer.current = null;
    setPending(null);
    setEditing(false);
    setCreating(false);
    setReadyId(id);
    sheet.openIfStacked();
  };
  const taskPane = (id: number, preparing: boolean) => (
    <TaskPane
      key={`task:${preparing ? editor + 1 : editor}:${id}:${searchParams.get("applicationId") ?? ""}`}
      id={id}
      onPrepared={
        preparing
          ? (available) => {
              setPending(null);
              if (!available) return;
              pinned.current = id;
              setEditor((value) => value + 1);
              setActiveId(id);
            }
          : undefined
      }
      pendingProgress={pendingProgress}
      forApplicationId={
        Number(searchParams.get("stepId")) === id
          ? Number(searchParams.get("applicationId")) || null
          : null
      }
      onEditing={setEditing}
      onMissing={missing}
      onPark={async (id, parked) => {
        const result = await undoable(
          () => runTriage("park_needs_you", { taskIds: [id], parked }),
          ({ changed }) =>
            !changed
              ? {
                  title: "This item already changed.",
                  tone: "warning",
                }
              : parked
                ? "Parked for later."
                : "Back in Needs you.",
        );
        return result !== null;
      }}
      onResolved={resolved}
    />
  );
  const readyCount = visibleReadyRows.length;
  const readyLabel = readyCount.toLocaleString();
  const uncertainCount = visibleUncertainRows.length;
  const uncertainLabel = uncertainCount.toLocaleString();
  const walkSites = () =>
    workThrough.start(siteRows.map((row) => toWorkItem(row)));
  const hasSignInSites = siteRows.some((row) => row.kind === "sign_in");
  const hasCaptchaSites = siteRows.some((row) => row.kind === "captcha");
  const sitesOnlySignIn = !hasCaptchaSites && kind !== "captcha";
  const sitesOnlyCaptcha =
    (hasCaptchaSites && !hasSignInSites) ||
    (kind === "captcha" && !hasSignInSites);
  const sitesHeader = (inList: boolean) => (
    <GroupHeader
      action={
        walk
          ? null
          : {
              label: sitesOnlySignIn
                ? "Sign in to each"
                : sitesOnlyCaptcha
                  ? "Verify each"
                  : "Open each site",
              onClick: walkSites,
            }
      }
      group="sites"
      inList={inList}
      // Counted as the rows: sign-ins merge per host and security checks stay
      // per source. Until every site page is read (or after one failed) the
      // sites are not counted, so the label never states the raw count.
      label={
        sitesUnresolved
          ? `${
              sitesOnlySignIn
                ? "Job sites need you to sign in"
                : sitesOnlyCaptcha
                  ? "Job sites need verification"
                  : "Job sites need you"
            } · ${sitesFailed ? "couldn’t count them" : "counting…"}`
          : sitesOnlySignIn
            ? `${plural(siteRows.length, "job site needs", "job sites need")} you to sign in`
            : sitesOnlyCaptcha
              ? `${plural(siteRows.length, "job site needs", "job sites need")} verification`
              : `${plural(siteRows.length, "job site needs", "job sites need")} you`
      }
      onToggle={() => setSitesExpanded(!sitesOpen)}
      open={sitesOpen}
    />
  );
  const showGroups = tab === "tasks" && !text && !employer;
  // The list also includes parked tasks. Ready and uncertain forms have
  // their own sections and do not participate in task pagination.
  // Until the counts are read, the rows read so far are the only count
  // there is: never an all-clear beside items that wait.
  const blocked = text || kind || employer || !countsKnown ? total : totalTasks;
  const hasProgress = queues.progress.length > 0;
  const summary =
    tab === "tasks" ? (
      <span className="tabular-nums">
        {!list.countsKnown || (!countsKnown && list.error !== null)
          ? list.loading
            ? "Reading what needs you…"
            : "Not read yet"
          : !text &&
              !kind &&
              !employer &&
              allItemsKnown &&
              (counts.parked || readyCount || uncertainCount)
            ? `${plural(allItems, "item", "items")}${counts.parked ? ` · ${counts.parked} parked` : ""}`
            : blocked + (employer ? 0 : standalone) === 0
              ? readyCount || uncertainCount || hasProgress
                ? "No blocked steps"
                : "Nothing needs you"
              : `${plural(blocked + (employer ? 0 : standalone), "item needs", "items need")} you`}
        {/* The badge counts every waiting item; sign-ins on one host are
            one row and one step: say how many Work through takes when the
            two differ. */}
        {tab === "tasks" &&
        !text &&
        !kind &&
        !employer &&
        countsKnown &&
        !sitesUnresolved &&
        list.nextCursor === null &&
        list.total + siteRows.length !== blocked
          ? ` · ${(list.total + siteRows.length).toLocaleString()} to work through`
          : ""}
        {readyCount > 0 ? ` · ${readyLabel} ready to send` : ""}
        {uncertainCount > 0 ? ` · ${uncertainLabel} uncertain` : ""}
      </span>
    ) : (
      // The two lists below, as filtered: answers for any employer, and
      // those kept for one employer that later forms still use. Withdrawn
      // ones are records, not answers.
      <span className="tabular-nums" data-saved-summary>
        {employerAnswers.rows === null
          ? plural(total, "saved answer", "saved answers")
          : `${plural(
              total + employerAnswerRows.inUse.length,
              "saved answer",
              "saved answers",
            )} · ${total.toLocaleString()} for any employer · ${employerAnswerRows.inUse.length.toLocaleString()} kept for one employer${
              employerAnswerRows.withdrawn.length
                ? ` · ${employerAnswerRows.withdrawn.length.toLocaleString()} withdrawn`
                : ""
            }`}
      </span>
    );
  const showingSheet =
    sheet.open && (activeId !== null || creating || Boolean(readyRow));
  const footer =
    tab !== "tasks" ? (
      <div className="border-t border-(--surface-panel-border) px-4 py-5">
        <EmployerAnswersSection
          answers={employerAnswers}
          filtered={!!text}
          headingLevel={2}
        />
      </div>
    ) : (
      <>
        {appsLoaded && !sitesOpen && siteRows.length > 0
          ? sitesHeader(false)
          : null}
        {readyCount > 0 ? (
          <section aria-label="Ready for you to send" data-needs-group="ready">
            <GroupHeader
              group="ready"
              label={<>Ready to send <CountFigure count={readyCount} known slot="needs-you:ready" /></>}
            />
            <ul className="m-0 grid list-none p-0">
              {visibleReadyRows.map((row) => (
                <li key={row.id}>
                  {/* Picked like any other item: its details (Send, Open
                      application, what went on the form) show beside the
                      list, never the item picked before it. */}
                  <SelectableRow
                    aria-controls={LIST_DETAIL_REGION_ID}
                    className={cn(
                      jobFinderListRowClassName,
                      LIST_ROW_SELECT_PAD_CLASS,
                    )}
                    data-ready-application-id={row.id}
                    onClick={() => selectReady(row.id)}
                    selected={readyRow?.id === row.id}
                    title={row.error ?? "Show the filled form's details"}
                    type="button"
                  >
                    <span className={jobFinderListRowLinesClassName}>
                      <strong className={jobFinderListRowTitleClassName}>
                        {row.title}
                      </strong>
                      <span className={jobFinderListRowMetaClassName}>
                        {[row.company, row.location]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      {/* Why a Send for me form waits, when it has a reason. */}
                      <span
                        className={cn(
                          jobFinderListRowStatusClassName,
                          "text-foreground-soft",
                        )}
                      >
                        {row.error ?? "Filled in. Review it and send."}
                      </span>
                    </span>
                  </SelectableRow>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </>
    );
  return (
    <LockedScreenLayout
      contentClassName="flex flex-col overflow-hidden"
      lockContentHeight
      lockStacked
      topContent={
        <div
          className="grid gap-2 pb-3"
          data-needs-editing={editing ? "true" : "false"}
          data-needs-employer={employer || undefined}
          data-needs-list-state={JSON.stringify({
            tab,
            text,
            kind,
            focusId: readyRow ? undefined : (activeId ?? undefined),
            selectedIds: [...visibleSelection.ids],
            all: selection.all,
          })}
        >
          <PageHeader
            actions={
              tab === "tasks" ? (
                // The same plain link as Workbench and By application.
                <SavedAnswersLink />
              ) : tab === "saved" ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setCreating(true);
                    setEditing(false);
                    setSelection(NO_SELECTION);
                    sheet.openIfStacked();
                  }}
                >
                  Add answer
                </Button>
              ) : undefined
            }
            title="Needs you"
            description={headerDescription}
          />
          <SegmentedControl
            className="self-start"
            label="Needs you view"
            variant="tabs"
            value={tab}
            onValueChange={(value) =>
              value === "workbench" || value === "application"
                ? props.onView(value)
                : setTab(value)
            }
            options={[
              {
                value: "workbench" as const,
                label: (
                  <span className="flex items-center gap-1.5">
                    Workbench
                    <CountFigure
                      count={workbenchCount}
                      known={allItemsKnown}
                      slot="needs-you:workbench"
                    />
                  </span>
                ),
                title: VIEW_HINTS.workbench,
                ariaLabel: `Workbench ${countText(workbenchCount, allItemsKnown)}`,
              },
              {
                value: "application" as const,
                label: (
                  <span className="flex items-center gap-1.5">
                    By application
                    <CountFigure
                      count={
                        (workload.blocked ?? 0) + (applicationCount ?? 0)
                      }
                      known={allItemsKnown && workload.blocked !== null}
                      slot="needs-you:application"
                    />
                  </span>
                ),
                title: VIEW_HINTS.application,
                ariaLabel: `By application ${countText(
                  (workload.blocked ?? 0) + (applicationCount ?? 0),
                  allItemsKnown && workload.blocked !== null,
                )}`,
              },
              {
                value: "tasks",
                label: (
                  <span className="flex items-center gap-1.5">
                    All items
                    <CountFigure
                      count={allItems}
                      known={allItemsKnown}
                      slot="needs-you:tasks"
                    />
                  </span>
                ),
                title: VIEW_HINTS.list,
                ariaLabel: `All items ${countText(allItems, allItemsKnown)}`,
              },
              // Saved answers live in Profile › Answers; an Assistant link
              // to the full manager still opens it here.
              ...(tab === "saved"
                ? [
                    {
                      value: "saved" as const,
                      label: (
                        <span className="flex items-center gap-1.5">
                          Saved answers
                          <CountFigure
                            count={counts.saved + (counts.employerAnswers ?? 0)}
                            known={countsKnown}
                            slot="needs-you:saved"
                          />
                        </span>
                      ),
                      ariaLabel: `Saved answers ${countText(counts.saved + (counts.employerAnswers ?? 0), countsKnown)}`,
                    },
                  ]
                : []),
            ]}
          />
          {showProgress && progressError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
              Couldn’t check application progress.{" "}
              <Button
                variant="outline"
                size="sm"
                onClick={() => void refreshAfterAnswer()}
              >
                Try again
              </Button>
            </div>
          ) : showProgress && (checkingProgress || queues.progress.length > 0) && (
            <AnswerProgressRows
              {...progress}
              recipients={queues.progress}
              onDismiss={() => props.followUp.dismiss(queues.progress)}
              retained={props.followUp.retained}
            />
          )}
          {tab === "tasks"
            ? accountNeeds.map((need) => (
                <AiAccountNeedItem
                  key={need.id}
                  need={need}
                  onOpenSettings={() =>
                    void navigateTo("/job-finder/settings#settings-ai-behavior")
                  }
                />
              ))
            : null}
          {tab === "tasks" ? <SiteProfileStepsNotice steps={siteSteps} /> : null}
          {tab === "tasks" && uncertainCount > 0 ? (
            <UncertainSendsCard
              compact={showingSheet || searchParams.has("stepId") || list.total > 0}
              onRefresh={() => void uncertain.refresh()}
              onSettled={uncertain.remove}
              rows={queues.uncertain}
              answered={queues.shown}
            />
          ) : null}
          {tab === "tasks" && !showingSheet && (employerSummaries.length > 0 || employer) ? (
            <div
              aria-label="Filter by employer"
              // One row that scrolls sideways, so many employers never push
              // the answer pane down; the padding keeps focus rings unclipped.
              className="-m-1 flex min-w-0 items-center gap-1.5 overflow-x-auto p-1 [scrollbar-width:thin] [&>button]:shrink-0"
              data-needs-employer-strip
            >
              <Button
                aria-pressed={!employer}
                onClick={() => setEmployerFilter("")}
                size="toolbar"
                variant={!employer ? "primary" : "outline"}
              >
                All employers
              </Button>
              {employerSummaries.slice(0, 8).map((entry) => {
                const selected =
                  employer.toLowerCase() === entry.company.toLowerCase() ||
                  employer.toLowerCase() === entry.employerKey;
                return (
                  <Button
                    key={entry.employerKey}
                    aria-pressed={selected}
                    onClick={() =>
                      setEmployerFilter(selected ? "" : entry.company)
                    }
                    size="toolbar"
                    title={`${entry.company}: ${entry.openTaskCount} unresolved across ${entry.waitingApplicationCount} waiting ${entry.waitingApplicationCount === 1 ? "application" : "applications"}`}
                    variant={selected ? "primary" : "outline"}
                  >
                    <span className="max-w-56 truncate">
                      {`${entry.company} · ${entry.openTaskCount} ${entry.openTaskCount === 1 ? "step" : "steps"}`}
                    </span>
                  </Button>
                );
              })}
              {employer &&
              !employerSummaries.some(
                (entry) =>
                  entry.company.toLowerCase() === employer.toLowerCase() ||
                  entry.employerKey === employer.toLowerCase(),
              ) ? (
                <Button
                  aria-pressed
                  onClick={() => setEmployerFilter("")}
                  size="toolbar"
                  title={employer}
                  variant="primary"
                >
                  <span className="max-w-56 truncate">{`${employer} ×`}</span>
                </Button>
              ) : null}
            </div>
          ) : null}
          {tab === "tasks" && kind ? (
            <p className="flex items-center gap-2 text-sm text-foreground-soft">
              Showing {KIND_FILTER_LABEL[kind].toLowerCase()} only.
              <Button
                onClick={() =>
                  setSearchParams(
                    (previous) => {
                      const next = new URLSearchParams(previous);
                      next.delete("kind");
                      return next;
                    },
                    { replace: true },
                  )
                }
                size="toolbar"
                variant="ghost"
              >
                Show everything
              </Button>
            </p>
          ) : null}
          {walk && walkItem ? (
            <p
              className="flex flex-wrap items-center gap-2 text-sm text-foreground-soft"
              data-needs-walk
              role="status"
            >
              {walk.paused ? (
                <>
                  Paused at {walk.index + 1} of {walk.items.length}
                  <Button onClick={() => workThrough.resume()} size="toolbar">
                    Continue
                  </Button>
                </>
              ) : (
                <>
                  <span>
                    {walkItem.kind === "site"
                      ? `${walkItem.siteKind === "captcha" ? "Verifying" : "Signing in"} · ${walkItem.label} · `
                      : "Working through "}
                    {walk.index + 1} of {walk.items.length}
                  </span>
                  <Button
                    onClick={() => workThrough.skip()}
                    size="toolbar"
                    variant="outline"
                  >
                    Skip
                  </Button>
                </>
              )}
              <Button
                onClick={() => workThrough.stop()}
                size="toolbar"
                variant="ghost"
              >
                Stop
              </Button>
            </p>
          ) : null}
          {/* A failed list read is shown in the list itself (ListPane's
              error state, with Try again); a failed selection check is
              here, with its own way on. */}
          {resolvedSelection.error ? (
            <p
              className="flex flex-wrap items-center gap-2 text-(length:--text-small) text-foreground"
              role="alert"
            >
              <span>{resolvedSelection.error}</span>
              <Button
                onClick={resolvedSelection.retry}
                size="toolbar"
                type="button"
                variant="outline"
              >
                Check again
              </Button>
            </p>
          ) : null}
        </div>
      }
    >
      <ListDetailLayout
        detailId={LIST_DETAIL_REGION_ID}
        sheet={{
          open: showingSheet,
          onClose: sheet.close,
        }}
        list={
          <ListPane<Item>
            activeId={readyRow ? null : activeId}
            fillStacked
            // The first read paints its rows' placeholders at once; later
            // tab and filter switches keep the short wait.
            immediatePlaceholder={!list.countsKnown}
            label={
              tab === "tasks" ? "Things needing you" : "Saved form answers"
            }
            noun={tab === "tasks" ? "item" : "answer"}
            rows={rows}
            total={total}
            // Until every site page is read the merged count is unknown:
            // "Select all matching", never the raw sign-in count.
            totalCapped={
              list.totalCapped || sites.totalCapped || sitesUnresolved
            }
            loading={list.loading}
            error={
              list.error ? describeFailure(list.error).sentence : null
            }
            onRetry={() => {
              // List, site rows and counts recover together: the summary
              // and tabs never stay behind the rows they describe.
              void list.refresh();
              void sites.refresh();
              void refreshNeedsYouCounts();
            }}
            hasMore={
              !editing &&
              (list.nextCursor !== null ||
                (sitesOpen && sites.nextCursor !== null))
            }
            onLoadMore={() =>
              void (list.nextCursor !== null || !showSites
                ? list.loadMore()
                : sites.loadMore())
            }
            footer={footer}
            selection={visibleSelection}
            selectedCount={selectedCount}
            counting={visibleSelection.all && sitesPending}
            countText={
              visibleSelection.all && sitesFailed ? "Couldn’t count" : undefined
            }
            onSelectionChange={setSelection}
            summary={summary}
            toolbar={
              <Input
                id="needs-you-filter"
                aria-label="Filter Needs you"
                className="min-w-0 flex-1"
                size="toolbar"
                type="search"
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Find a question  /"
              />
            }
            bulkActions={
              tab === "tasks" ? (
                visibleSelection.all && sitesFailed ? (
                  // A site page failed: the sign-ins it holds are not
                  // counted, so nothing starts until they are.
                  <span className="flex items-center gap-2" role="alert">
                    <span className="hidden truncate text-(length:--text-small) text-(--warning-text) @2xl/listbar:inline">
                      Couldn’t read every job site
                    </span>
                    <Button
                      onClick={() => void sites.loadMore()}
                      size="toolbar"
                      title={
                        sites.error
                          ? describeFailure(sites.error, {
                              action: "read every job site",
                            }).userMessage
                          : undefined
                      }
                      variant="outline"
                    >
                      Try again
                    </Button>
                  </span>
                ) : workError ? (
                  // The full selection could not be read: say so here,
                  // with the way on, rather than start a part of it.
                  <span className="flex items-center gap-2" role="alert">
                    <span className="hidden truncate text-(length:--text-small) text-(--warning-text) @2xl/listbar:inline">
                      Couldn’t read every selected item
                    </span>
                    <Button
                      onClick={() => void startWork()}
                      size="toolbar"
                      title={workError}
                      variant="outline"
                    >
                      Try again
                    </Button>
                  </span>
                ) : (
                  <Button
                    aria-label={`Work through ${plural(selectedCount, "selected item", "selected items")}`}
                    disabled={
                      resolvingWork || (visibleSelection.all && sitesPending)
                    }
                    pending={resolvingWork}
                    size="toolbar"
                    onClick={() => void startWork()}
                  >
                    {visibleSelection.all && sitesPending
                      ? "Work through"
                      : `Work through ${selectedCount.toLocaleString()}`}
                  </Button>
                )
              ) : (
                <Button
                  aria-label={`Forget ${plural(selectedCount, "selected answer", "selected answers")}`}
                  size="toolbar"
                  variant="outline"
                  pending={busy}
                  disabled={
                    busy ||
                    resolvedSelection.pending ||
                    Boolean(resolvedSelection.error)
                  }
                  onClick={() => {
                    setBusy(true);
                    void forget(
                      selection.all
                        ? list.rows
                            .filter((row) =>
                              isSelected(visibleSelection, row.id),
                            )
                            .map((row) => row.id)
                        : [...visibleSelection.ids],
                      selection.all,
                    )
                      .catch((error) =>
                        showToast(failureToast(error, "forget saved answers")),
                      )
                      .finally(() => setBusy(false));
                  }}
                >
                  {`Forget ${selectedCount.toLocaleString()}`}
                </Button>
              )
            }
            empty={
              text ? (
                <ListEmpty
                  action={{ label: "Clear filter", onClick: () => setText("") }}
                  title={`Nothing matches “${text.trim()}”`}
                />
              ) : employer && tab === "tasks" ? (
                <ListEmpty
                  action={{
                    label: "Show all employers",
                    onClick: () => setEmployerFilter(""),
                  }}
                  detail={`No unresolved Needs you items remain for ${employer}.`}
                  title={hasProgress ? `No more questions or site steps for ${employer}` : `All caught up for ${employer}`}
                />
              ) : tab === "tasks" && readyCount > 0 ? (
                <div
                  className="grid justify-items-start gap-3"
                  data-needs-ready-summary
                >
                  <p>
                    {!hasProgress && "Nothing is blocked. "}
                    {readyCount === 1
                      ? "1 application is"
                      : `${readyLabel} applications are`}{" "}
                    filled in and waiting for your Send, listed below.
                  </p>
                  <Button
                    onClick={() => {
                      selectReady(visibleReadyRows[0]!.id);
                      void openReady(visibleReadyRows[0]!.id);
                    }}
                    size="sm"
                  >
                    Review and send
                  </Button>
                </div>
              ) : tab === "tasks" && hasProgress ? (
                <ListEmpty
                  action={{
                    label: "See applications",
                    onClick: () => void navigateTo("/job-finder/applications"),
                  }}
                  title="No more questions or site steps"
                  detail="See the applications above for the next step on each form."
                />
              ) : tab === "tasks" ? (
                <ListEmpty
                  action={{
                    label: "See applications",
                    onClick: () => void navigateTo("/job-finder/applications"),
                  }}
                  detail={describeWaitingAbove({
                    aiAccount: accountNeeds.length > 0,
                    siteSetup: siteSteps.length > 0,
                    uncertain: uncertainCount > 0,
                  })}
                  title={
                    standalone > 0 || uncertainCount > 0
                      ? "Nothing else needs you"
                      : "You're all caught up"
                  }
                />
              ) : (
                <ListEmpty
                  action={{
                    label: "Add answer",
                    onClick: () => {
                      setCreating(true);
                      setEditing(false);
                      setSelection(NO_SELECTION);
                    },
                  }}
                  detail={
                    employerAnswers.rows?.length
                      ? "Answers kept for one employer are below. Answers you save for any employer fill the same question on later forms."
                      : "Answers you save fill the same question on later forms. Save one from a question, or add one now."
                  }
                  title={
                    employerAnswers.rows?.length
                      ? "No answers saved for any employer"
                      : "No saved answers yet"
                  }
                />
              )
            }
            renderRow={(row, state) =>
              isSite(row) ? (
                <Fragment key={row.id}>
                  {row.id === siteRows[0]?.id ? sitesHeader(true) : null}
                  <ListRowFrame
                    {...state}
                    id={row.id}
                    title={
                      row.kind === "captcha"
                        ? `Verify ${row.label}`
                        : `Sign in to ${row.label}`
                    }
                    meta={
                      row.tasks.length > 1
                        ? // Sign-ins, the unit of the items: the group
                          // header counts job sites (hosts), so "51 sites"
                          // under "2 job sites" read as a contradiction.
                          `${row.host} · ${row.tasks.length.toLocaleString()} ${row.kind === "captcha" ? "checks" : "sign-ins"}`
                        : row.host
                    }
                    status={
                      {
                        checking: "Checking…",
                        still: "Still can't read it",
                        none:
                          row.kind === "captcha"
                            ? "Security check blocked search"
                            : "Search couldn't read this site",
                      }[
                        siteCheck(
                          checks,
                          row.tasks.map((task) => task.id),
                        ) ?? "none"
                      ]
                    }
                    onActivate={openRow}
                    onToggle={toggle}
                  />
                </Fragment>
              ) : (
                <Fragment key={row.id}>
                  {showGroups &&
                  siteRows.length > 0 &&
                  row.id === list.rows[0]?.id ? (
                    <GroupHeader
                      group="applications"
                      inList
                      label={<>Holding up applications <CountFigure count={list.total} known slot="needs-you:holding" /></>}
                    />
                  ) : null}
                  <ListRowFrame
                    key={row.id}
                    {...state}
                    id={row.id}
                    title={
                      "blockedUrl" in row && row.blockedUrl
                        ? "Finish in your own browser"
                        : handoffText(row.prompt, null)
                    }
                    meta={
                      "source" in row && row.source
                        ? row.source.label
                        : "waitingFor" in row && row.waitingFor
                          ? waitingLabel(row.waitingFor)
                          : [
                              row.scope.country,
                              row.scope.siteOrigin,
                              "preview" in row && savedAnswerOptions(row.options),
                            ]
                              .filter(Boolean)
                              .join(" · ") ||
                            ("preview" in row
                              ? "Reusable answer"
                              : "Application")
                    }
                    trailing={
                      "preview" in row
                        ? undefined
                        : siteName(row.source?.url ?? row.scope.siteOrigin)
                    }
                    status={
                      "preview" in row
                        ? row.needsConfirmation
                          ? "Review saved answer"
                          : row.preview
                        : row.parkedAt
                          ? "Parked"
                          : row.blockedUrl
                            ? "Blocked"
                            : KIND[row.kind]
                    }
                    onActivate={openRow}
                    onToggle={toggle}
                  />
                </Fragment>
              )
            }
          />
        }
        detail={
          // As a sheet, one card: Back and the item share the frame (the
          // item's own border and corners went inside the sheet's, two
          // nested cards with the outer corners showing above).
          <div className="flex min-h-0 min-w-0 flex-1 flex-col stacked:overflow-hidden stacked:rounded-(--radius-panel) stacked:border stacked:border-(--surface-panel-border) stacked:bg-(--surface-panel-shell) [&>*:last-child]:flex-1 stacked:[&>section]:rounded-none stacked:[&>section]:border-0">
            <DetailSheetBack onBack={sheet.close} />
            {tab === "saved" && creating ? (
              <CreateAnswerPane
                onEditing={setEditing}
                onCreated={(value) => {
                  setCreating(false);
                  setEditing(false);
                  pinned.current = value.id;
                  setActiveId(value.id);
                  showToast({
                    title: "Answer saved for future forms.",
                    tone: "success",
                  });
                  void list.refresh();
                }}
              />
            ) : readyRow ? (
              <ApplicationDetail
                key={`ready:${readyRow.id}`}
                jobId={readyRow.jobId}
              />
            ) : activeId === null ? (
              <EmptyPane
                label="Details"
                list={besideList({
                  rows,
                  loading: list.loading,
                  error: list.error,
                })}
              >
                Pick an item to see it here.
              </EmptyPane>
            ) : tab === "tasks" && site ? (
              <section
                id={LIST_DETAIL_REGION_ID}
                aria-label={
                  site.kind === "captcha" ? "Site verification" : "Site sign-in"
                }
                data-needs-detail-id={activeId}
                className="surface-panel-shell overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) p-5"
              >
                <SourceNeedPane
                  key={site.id}
                  check={siteCheck(
                    checks,
                    site.tasks.map((task) => task.id),
                  )}
                  host={site.host}
                  prompt={site.tasks[0]?.prompt}
                  site={toWorkItem(site)}
                />
              </section>
            ) : tab === "tasks" ? (
              taskPane(activeId, false)
            ) : (
              <SavedAnswerPane
                key={`answer:${activeId}`}
                id={activeId}
                onEditing={setEditing}
                onMissing={missing}
                onSaved={(message) => {
                  showToast({ title: message, tone: "success" });
                  void list.refresh();
                }}
                onForget={forget}
              />
            )}
            {pending && taskPane(pending.id, true)}
          </div>
        }
      />
    </LockedScreenLayout>
  );
}
