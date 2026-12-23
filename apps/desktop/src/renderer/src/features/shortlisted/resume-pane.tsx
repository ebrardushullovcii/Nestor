import {
  applicationPageUrl,
  ResumeViewModeSchema,
  RESUME_VIEW_MODE_OPTIONS,
  writesResumesOnShortlist,
  type EmployerNeedsYouSummary,
  type JobDetail,
  type ResumeCommandOutputs,
  type ResumeDraft,
  type ResumePreviewResult,
  type ResumeViewMode,
  type ResumeLevel,
  type ShortlistedApplication,
  type StoredResume,
} from "@nestor/contracts";
import {
  ExternalLink,
  FileText,
  RotateCcw,
  Undo2,
  Redo2,
  ArrowLeftToLine,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useToast } from "@renderer/components/ui/toast";
import { openUrlInJobFinderBrowser } from "@renderer/features/job-finder/components/open-outside-links";
import {
  DetailSheetBack,
  EmptyPane,
  type BesideList,
  isMacPlatform,
  ListReadError,
  modShortcut,
  useListDetailRegionId,
} from "@renderer/features/job-lists";
import { cn } from "@renderer/lib/cn";
import {
  ASSISTANT_PANEL,
  isEditableShortcutTarget,
} from "@renderer/lib/shortcut-events";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { applyFailureLine } from "../applications/apply-failure";
import type { StopReason } from "./application-stop-reason";
import { OpenApplicationNeed } from "../needs-you/open-application-need";
import {
  ShortlistJobDetails,
  ShortlistJobDetailsButton,
} from "./shortlist-job-details";

import { RowStatusMark } from "./calm-status";
import { ResumeDiffPanel } from "./resume-diff-panel";
import {
  attachUserRewriteNoteToDraft,
  computeResumeBaseDiff,
  EMPTY_RESUME_BASE_DIFF,
  type ResumeBaseProfile,
} from "./resume-diff";
import { ResumeEditor, type ResumeEditorFocusRequest } from "./resume-editor";
import { CompactNoteStrip } from "./compact-note";
import { ResumeExportMenu } from "./resume-export-menu";
import { buildResumeNoticeItems } from "./resume-pane-notices";
import {
  coverLetterAvailable,
  CoverLetterToggle,
  ShortlistedCoverLetter,
} from "./shortlisted-cover-letter";
import { aiAccessStep } from "../applications/ai-access-wait";
import {
  ResumeFailureNotice,
  resumeFailureNoticeKey,
} from "./resume-failure-notice";
import { useResumeNoticeDismissals } from "./resume-notice-dismissal";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../job-finder/lib/job-finder-route-hrefs";
import {
  ResumePaperSkeleton,
  ResumePreview,
  type ResumePreviewTarget,
} from "./resume-preview";
import { OriginalResumeFile, useOriginalResumeFile } from "./original-resume";
import {
  applyFailed,
  shortlistedBadge,
  LEVEL_CHOICE_HINT,
  LEVEL_LABEL,
  LEVELS,
} from "./resume-format";
import { openPreparedApplication } from "@renderer/features/applications/open-application";
import { describeError, type SaveStatus, type useResume } from "./use-resume";
import { savedFileToast } from "@renderer/features/job-finder/lib/saved-file-toast";

type ResumeTemplates = ResumeCommandOutputs["get_resume"]["templates"];

interface PaneSnapshot {
  job: JobDetail;
  resume: StoredResume | null;
  rawDraft: ResumeDraft | null;
  templates: ResumeTemplates;
  preview: ResumePreviewResult | null;
  previewError: string | null;
  dirty: boolean;
  saveStatus: SaveStatus;
  saveError: string | null;
  loadError: string | null;
  stopReason: StopReason | null;
  canApply: boolean | undefined;
  application: ShortlistedApplication | null;
  endedLabel: string | undefined;
  employerNeedsYou: EmployerNeedsYouSummary | null;
  eligibilityNote: string | null;
}

/**
 * Returns the draft to display for the currently selected level.
 * Preserves existing drafts when `state === "queued"` (stale after profile
 * update) or `state === "failed"` (interrupted posting verification / refresh)
 * while excluding cross-level Undo remnants during an active level switch.
 */
function resolveVisibleDraft(
  resume: StoredResume | null,
  rawDraft: ResumeDraft | null,
  dirty: boolean,
): ResumeDraft | null {
  if (!rawDraft) return null;
  if (resume?.state === "ready" || dirty) return rawDraft;
  if (resume?.level === "original") return null;
  if (resume?.previousLevel && resume.previousLevel !== resume.level) {
    return null;
  }
  return rawDraft;
}

/**
 * Safety ceiling for holding the outgoing snapshot while a staged preview
 * iframe loads off-screen. Under real-profile load, a cold `srcDoc` frame
 * routinely finishes `onLoad` around 150–250ms; 450ms lets `onLoad` promote
 * header, `Changes (N)`, scroll reset, and paper in one atomic frame (zero
 * cross-job stale résumé flash) while still bounding pathological stalls.
 */
const STAGE_PROMOTE_TIMEOUT_MS = 450;

/** Until a job has its own level, show the preference the writer will use.
 * Both Apply and rewrite_resume resolve it again in the service. */
function useProfileResumeDefaults(enabled: boolean) {
  const [defaults, setDefaults] = useState<{
    level: ResumeLevel | null;
    writeOnShortlist: boolean | null;
  }>({ level: null, writeOnShortlist: null });
  useEffectWhileKeptRouteShown(() => {
    if (!enabled) return;
    let revision = 0;
    const refresh = async () => {
      const read = ++revision;
      try {
        const [settings, goals] = await Promise.all([
          window.nestor.jobs.run("get_settings", {}),
          window.nestor.jobs.run("get_profile_goals", {}),
        ]);
        if (read !== revision) return;
        const level: ResumeLevel | null =
          settings?.resumeApplicationMode === "original_resume"
            ? "original"
            : goals?.tailoringMode === "conservative"
              ? "light"
              : goals?.tailoringMode === "aggressive"
                ? "aggressive"
                : goals?.tailoringMode === "balanced"
                  ? "tailored"
                  : null;
        setDefaults({
          level,
          writeOnShortlist: settings
            ? writesResumesOnShortlist(settings)
            : null,
        });
      } catch {
        if (read === revision)
          setDefaults({ level: null, writeOnShortlist: null });
      }
    };
    void refresh();
    const off = window.nestor.jobs.onChange(({ cause }) => {
      if (cause === "settings" || cause === "profile") void refresh();
    });
    return () => {
      revision++;
      off();
    };
  }, [enabled]);
  return defaults;
}

/** One shortlisted job's resume, optional approval and single-job Apply. */
export function ResumePane(props: {
  view: ReturnType<typeof useResume>;
  sendsAutomatically: boolean;
  canApply?: boolean | undefined;
  /** Apply's open work on this job, which replaces Apply while it runs. */
  application?: ShortlistedApplication | null;
  /** How this job's earlier application ended, when its row names it. */
  endedLabel?: string | undefined;
  /** Unresolved Needs you items currently holding up sibling applications at this employer. */
  employerNeedsYou?: EmployerNeedsYouSummary | null;
  onApprove: () => void;
  /** Approves the resume and immediately queues Apply (`Cmd+Enter`). */
  onApproveAndApply?: () => void;
  approving: boolean;
  approvingAndApplying?: boolean;
  onApply: () => void;
  applying: boolean;
  onMoveBack: () => void;
  /** Stacked under a sheet: closes the sheet back to the list. */
  onBack?: () => void;
  /** The list (or this job) is still loading: a skeleton, not "pick a job". */
  listLoading?: boolean;
  /** The list beside it: with nothing in it, there is nothing to pick. */
  list?: BesideList;
  /** Rows are ticked: the bulk bar holds the filled action; this one steps down. */
  bulkActive?: boolean;
  /** Why the person may not be eligible for this role, from the posting or fit. */
  eligibilityNote?: string | null;
  /** Called with the committed snapshot's job id so the list highlight flips in the same frame. */
  onDisplayedJobIdChange?: ((id: number | null) => void) | undefined;
  /** Filters the Shortlisted list to all jobs from this employer. */
  onFilterCompany?: ((company: string) => void) | undefined;
}) {
  const { view, sendsAutomatically } = props;
  const applyLabel = sendsAutomatically ? "Apply" : "Fill";
  const approveAndApplyLabel = sendsAutomatically
    ? "Approve & apply"
    : "Approve & fill";
  const approveShortcut = isMacPlatform() ? "⌘↵" : "Ctrl ↵";
  const approveShortcutHint = sendsAutomatically
    ? `${approveShortcut} approves & applies.`
    : `${approveShortcut} approves & fills for review.`;
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<"pdf" | "docx" | null>(
    null,
  );
  const [regeneratingJobId, setRegeneratingJobId] = useState<number | null>(
    null,
  );
  // The person's own choice of Changes (true) or the page (false), kept
  // from job to job. Before any choice, an Aggressive draft awaiting
  // approval opens on its changes; after one, every job opens the way they
  // chose (a job with nothing to compare yet shows its page and keeps the
  // choice for the next).
  const [preferChanges, setPreferChanges] = useState<boolean | null>(null);
  // The cover letter in the paper's place, open from job to job until the
  // person goes back to the resume.
  const [letterOpen, setLetterOpen] = useState(false);
  const [letterSaved, setLetterSaved] = useState<{
    jobId: number;
    saved: boolean;
  } | null>(null);
  const onLetterSavedChange = useCallback(
    (jobId: number, saved: boolean) => setLetterSaved({ jobId, saved }),
    [],
  );
  // A click on the page: the field it opens in Edit, and the field outlined
  // on the page, each scoped to the draft it was made on.
  const [focusRequest, setFocusRequest] = useState<{
    reviewKey: string;
    request: ResumeEditorFocusRequest;
  } | null>(null);
  const [activeTarget, setActiveTarget] = useState<{
    reviewKey: string;
    targetId: string;
  } | null>(null);
  const [baseProfile, setBaseProfile] = useState<ResumeBaseProfile | null>(
    null,
  );
  // The level just chosen, while its rewrite is being asked for: the page
  // turns into a "Rewriting the Light resume…" skeleton at once.
  const [pendingLevel, setPendingLevel] = useState<ResumeLevel | null>(null);
  const detailId = useListDetailRegionId();
  const [mode, setMode] = useState<ResumeViewMode>("read");
  const [explicitMode, setExplicitMode] = useState(false);
  const [expandedReview, setExpandedReview] = useState<string | null>(null);
  const consumedMode = useRef<{ key: string; waiting: boolean } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const { key: navigationKey } = useLocation();
  const parsedMode = ResumeViewModeSchema.safeParse(
    searchParams.get("resumeMode"),
  );
  const requestedMode = parsedMode.success ? parsedMode.data : null;
  useEffect(() => {
    let active = true;
    const jobsBridge = (
      window.nestor as Partial<typeof window.nestor> | undefined
    )?.jobs;
    if (!jobsBridge?.run) return undefined;
    void Promise.resolve(jobsBridge.run("get_profile", {}))
      .then((loaded) => {
        if (
          active &&
          loaded &&
          typeof loaded === "object" &&
          ("fields" in loaded || "experiences" in loaded)
        ) {
          setBaseProfile(loaded);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // Keep row-supplied props matched to `view.job.id` while an uncached switch
  // loads so every part of the incoming snapshot belongs to the same job.
  const lastRowPropsRef = useRef<{
    jobId: number;
    canApply: boolean | undefined;
    eligibilityNote: string | null;
    application: ShortlistedApplication | null;
    endedLabel: string | undefined;
    employerNeedsYou: EmployerNeedsYouSummary | null;
  } | null>(null);
  const usePreviousRowProps = Boolean(
    view.job && view.switching && lastRowPropsRef.current?.jobId === view.job.id,
  );
  const incomingRowProps = usePreviousRowProps
    ? lastRowPropsRef.current!
    : {
        jobId: view.job?.id ?? -1,
        canApply: props.canApply,
        eligibilityNote: props.eligibilityNote ?? null,
        application: props.application ?? null,
        endedLabel: props.endedLabel,
        employerNeedsYou: props.employerNeedsYou ?? null,
      };
  if (view.job && !view.switching) {
    lastRowPropsRef.current = {
      jobId: view.job.id,
      canApply: props.canApply,
      eligibilityNote: props.eligibilityNote ?? null,
      application: props.application ?? null,
      endedLabel: props.endedLabel,
      employerNeedsYou: props.employerNeedsYou ?? null,
    };
  }

  const incoming = useMemo<PaneSnapshot | null>(
    () =>
      view.job
        ? {
            job: view.job,
            resume: view.resume,
            rawDraft: view.draft,
            templates: view.templates,
            preview: view.preview,
            previewError: view.previewError,
            dirty: view.dirty,
            saveStatus: view.saveStatus,
            saveError: view.saveError,
            loadError: view.loadError,
            stopReason: view.stopReason ?? null,
            canApply: incomingRowProps.canApply,
            application: incomingRowProps.application,
            endedLabel: incomingRowProps.endedLabel,
            employerNeedsYou: incomingRowProps.employerNeedsYou,
            eligibilityNote: incomingRowProps.eligibilityNote,
          }
        : null,
    [
      view.job,
      view.resume,
      view.draft,
      view.templates,
      view.preview,
      view.previewError,
      view.dirty,
      view.saveStatus,
      view.saveError,
      view.loadError,
      view.stopReason,
      incomingRowProps.canApply,
      incomingRowProps.application,
      incomingRowProps.endedLabel,
      incomingRowProps.employerNeedsYou,
      incomingRowProps.eligibilityNote,
    ],
  );

  // Hold the previous committed job snapshot while the incoming job's hidden
  // preview iframe finishes loading (`onLoad`), then promote both the iframe
  // and the entire pane snapshot in one single atomic commit (zero header vs
  // tier pill vs iframe desync).
  const [committed, setCommitted] = useState<PaneSnapshot | null>(incoming);
  const latestIncomingRef = useRef<PaneSnapshot | null>(incoming);
  latestIncomingRef.current = incoming;

  const letterReady = coverLetterAvailable();
  const showLetter = letterReady && letterOpen;
  const committedDraft = committed
    ? resolveVisibleDraft(committed.resume, committed.rawDraft, committed.dirty)
    : null;
  const incomingDraft = incoming
    ? resolveVisibleDraft(incoming.resume, incoming.rawDraft, incoming.dirty)
    : null;
  const committedHasPreview = Boolean(
    committed &&
      committedDraft &&
      committed.preview?.html &&
      !showLetter &&
      mode !== "edit" &&
      pendingLevel === null &&
      regeneratingJobId !== committed.job.id &&
      committed.resume?.state !== "writing",
  );
  const incomingHasNewPreview = Boolean(
    incoming &&
      incomingDraft &&
      incoming.preview?.html &&
      incoming.preview.html !== committed?.preview?.html &&
      incoming.resume?.state !== "writing",
  );
  const shouldStage = Boolean(
    committed &&
      incoming &&
      committed.job.id !== incoming.job.id &&
      committedHasPreview &&
      incomingHasNewPreview,
  );
  const displayed = shouldStage ? committed : incoming;
  const stagedHtml = shouldStage ? (incoming?.preview?.html ?? null) : null;

  const onDisplayedJobIdChangeRef = useRef(props.onDisplayedJobIdChange);
  onDisplayedJobIdChangeRef.current = props.onDisplayedJobIdChange;
  const displayedJobId = displayed?.job.id ?? null;

  useLayoutEffect(() => {
    onDisplayedJobIdChangeRef.current?.(displayedJobId);
  }, [displayedJobId]);

  useEffect(() => {
    if (!shouldStage) {
      setCommitted((current) => (current === incoming ? current : incoming));
      return undefined;
    }
    const timer = window.setTimeout(() => {
      const next = latestIncomingRef.current;
      if (next && incoming && next.job.id === incoming.job.id) {
        setCommitted(next);
        onDisplayedJobIdChangeRef.current?.(next.job.id);
      }
    }, STAGE_PROMOTE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [shouldStage, incoming]);

  const promoteStaged = useCallback((html: string) => {
    const next = latestIncomingRef.current;
    if (next && next.preview?.html === html) {
      setCommitted(next);
      onDisplayedJobIdChangeRef.current?.(next.job.id);
    }
  }, []);

  const job = displayed?.job ?? null;
  const letterIsSaved = Boolean(
    job && letterSaved?.jobId === job.id && letterSaved.saved,
  );
  const resume = displayed?.resume ?? null;
  const draft = displayed
    ? resolveVisibleDraft(displayed.resume, displayed.rawDraft, displayed.dirty)
    : null;
  const effectiveApplication = displayed?.application ?? null;
  const effectiveEmployerNeedsYou = displayed?.employerNeedsYou ?? null;
  const effectiveEligibilityNote = displayed?.eligibilityNote ?? null;

  const profileDefaults = useProfileResumeDefaults(Boolean(job));
  const level = resume?.level ?? profileDefaults.level;
  const originalFile = useOriginalResumeFile(level === "original");
  const [writeRequested, setWriteRequested] = useState<number | null>(null);
  const unwritten = !resume || resume.state === "queued";
  useEffect(() => {
    if (!unwritten || writeRequested !== job?.id) setWriteRequested(null);
  }, [unwritten, job?.id, writeRequested]);

  const ready = resume?.state === "ready";
  const approved = Boolean(resume?.approvedAt);
  const needsAggressiveApproval = level === "aggressive" && !approved;
  const showChanges =
    mode === "read" &&
    !showLetter &&
    Boolean(draft) &&
    (preferChanges ?? needsAggressiveApproval);

  // Compute the cached base diff synchronously with the committed draft so the
  // `Changes (N)` label renders on Frame 0 without a 1-frame toolbar jump.
  const diffSummary = useMemo(
    () =>
      draft
        ? computeResumeBaseDiff(draft, baseProfile)
        : EMPTY_RESUME_BASE_DIFF,
    [draft, baseProfile],
  );

  useEffect(() => {
    consumedMode.current = null;
    setExplicitMode(false);
  }, [job?.id]);
  useEffectWhileKeptRouteShown(() => {
    if (!requestedMode) {
      if (consumedMode.current?.waiting)
        consumedMode.current = { key: navigationKey, waiting: false };
      else if (
        consumedMode.current &&
        consumedMode.current.key !== navigationKey
      ) {
        consumedMode.current = null;
        setExplicitMode(false);
      }
      return;
    }
    if (!draft || String(job?.id) !== searchParams.get("jobId")) return;
    setMode(requestedMode);
    setPreferChanges(false);
    setLetterOpen(false);
    setExplicitMode(true);
    consumedMode.current = { key: navigationKey, waiting: true };
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete("resumeMode");
        return next;
      },
      { replace: true },
    );
  }, [
    requestedMode,
    navigationKey,
    job?.id,
    draft,
    searchParams,
    setSearchParams,
  ]);

  const detailRef = useRef<HTMLElement>(null);
  // Only mount `<ResumeEditor>` while in `edit` mode or on wide screens
  // (`>= 88rem` pane width) where Edit sits beside the preview, avoiding
  // tearing down and building hundreds of hidden editor nodes on every click.
  const [wideEditor, setWideEditor] = useState(false);
  const hasJob = job !== null;
  useEffect(() => {
    const node = detailRef.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const check = (width: number) => {
      const rootPx =
        parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const next = width >= 88 * rootPx;
      setWideEditor((current) => (current === next ? current : next));
    };
    check(node.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) check(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasJob]);

  const notices = useResumeNoticeDismissals();
  const failedApply = applyFailed(effectiveApplication)
    ? effectiveApplication
    : null;
  // Waiting for AI access is Apply's own wait, not a failure to explain.
  const waitingForAi = Boolean(
    effectiveApplication && aiAccessStep(effectiveApplication.reason),
  );
  const hasJobFinderApi = Boolean(
    (window.nestor as Partial<typeof window.nestor> | undefined)?.jobFinder
      ?.applicationsForJobs,
  );
  const stopReason: StopReason | null =
    job && !waitingForAi && (failedApply || effectiveApplication === null)
      ? (displayed?.stopReason ??
        (!hasJobFinderApi && failedApply
          ? { state: "failed", text: applyFailureLine(failedApply.reason) }
          : null))
      : null;

  if (!displayed || !job) {
    if (view.loadError)
      return (
        <section
          aria-label="Resume"
          className="surface-panel-shell flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
          data-resume-read-error
          id={detailId}
        >
          {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
          <div className="grid flex-1 place-items-center p-6">
            <ListReadError
              error={view.loadError}
              kept="The job stays shortlisted and its resume is unchanged."
              onRetry={() => void view.refresh()}
              what="This resume"
            />
          </div>
        </section>
      );
    if (props.listLoading) return <ResumePaneSkeleton onBack={props.onBack} />;
    return (
      <EmptyPane label="Resume" list={props.list}>
        Pick a job to see its resume.
      </EmptyPane>
    );
  }

  // The application keeps its questions or its place in line until then.
  const waitingForApproval =
    needsAggressiveApproval &&
    (effectiveApplication?.lane === "awaiting_approval" ||
      effectiveApplication?.lane === "needs_you" ||
      effectiveApplication?.lane === "parked");
  const reviewKey = `${job.id}:${draft?.id}`;
  const chooseView = (next: ResumeViewMode | "changes") => {
    setExpandedReview(null);
    consumedMode.current = null;
    setLetterOpen(false);
    setMode(next === "changes" ? "read" : next);
    setExplicitMode(false);
    setPreferChanges(next === "changes");
  };
  // Click-to-edit: the clicked line opens in Edit with its field focused.
  // Beside a wide page the editor is already open; in a narrower pane Edit
  // takes the pane, as choosing Edit would.
  const editFromPreview = (target: ResumePreviewTarget) => {
    if (mode !== "edit") chooseView("edit");
    setFocusRequest((current) => ({
      reviewKey,
      request: { ...target, key: (current?.request.key ?? 0) + 1 },
    }));
    if (target.targetId)
      setActiveTarget({ reviewKey, targetId: target.targetId });
  };
  const editorRequest =
    focusRequest?.reviewKey === reviewKey ? focusRequest.request : null;
  const selectedTargetId =
    activeTarget?.reviewKey === reviewKey ? activeTarget.targetId : null;
  const canApply = displayed.canApply ?? (ready && !needsAggressiveApproval);
  const postingResult =
    resume?.state === "failed" ? resume.postingResult : undefined;
  const recoverableRead = resume?.state === "failed" && resume.recoverableRead;
  const applyHasTakenOver =
    recoverableRead && effectiveApplication && !failedApply;
  const paused = resume?.state === "queued" && Boolean(resume.error);
  const onDemand =
    unwritten &&
    !paused &&
    (canApply || profileDefaults.writeOnShortlist === false);
  // The same badge the job's row shows in the list beside it: one job, one
  // status, whichever of the two the person is looking at.
  const status = shortlistedBadge(
    {
      application: effectiveApplication,
      resume,
      endedLabel: displayed.endedLabel,
    },
    canApply,
    onDemand,
  );
  const isRegeneratingWithNote = regeneratingJobId === job.id;
  // Being written (or rewritten at another level): show the skeleton when an
  // active write/level switch is running, or when waiting to write a first
  // draft with no existing draft for this level yet.
  const writing =
    pendingLevel !== null ||
    isRegeneratingWithNote ||
    (!draft && unwritten && !paused && !onDemand && !effectiveApplication) ||
    resume?.state === "writing";
  const reviewing = Boolean(
    showChanges && draft && !writing && expandedReview === reviewKey,
  );
  const shownLevel = pendingLevel ?? level;
  const resumeName = shownLevel
    ? `${LEVEL_LABEL[shownLevel]} resume`
    : "resume";
  const writingLabel = resume?.providerWaiting
    ? "Waiting for the AI provider"
    : isRegeneratingWithNote
      ? "Rewriting with your note…"
      : pendingLevel !== null
        ? pendingLevel === "original"
          ? "Switching to your original resume"
          : `Rewriting the ${LEVEL_LABEL[pendingLevel]} resume…`
        : resume?.state === "queued" || !resume
          ? `Waiting to write the ${resumeName}`
          : `Writing the ${resumeName}…`;
  // Approve once the page is written; while it is written the button stays
  // an outlined, disabled one, never a filled one that looks ready.
  const canApprove = ready && !writing;
  const staleReason =
    resume?.state === "queued" ? (draft?.staleReason ?? null) : null;
  const staleQueued =
    resume?.state === "queued" &&
    !writing &&
    !paused &&
    (Boolean(staleReason) || Boolean(draft)) &&
    (!effectiveApplication || waitingForApproval);
  const cannotApproveTitle =
    resume?.state === "failed"
      ? "Recheck or rewrite this resume before approving"
      : staleQueued
        ? "Write a fresh resume before approving this draft"
        : paused
          ? "Resume writing is paused — retry before approving"
          : "You can approve it once the page is written";
  const employerNeedsYou = effectiveEmployerNeedsYou;
  // Each notice's key names what it says now (see resume-notice-dismissal):
  // closing one hides only that notice, and a changed one shows again.
  const employerNoticeKey = employerNeedsYou
    ? JSON.stringify([
        "employer-needs-you",
        job.id,
        employerNeedsYou.employerKey,
        employerNeedsYou.openTaskCount,
        employerNeedsYou.waitingApplicationCount,
      ])
    : null;
  const staleNoticeKey = JSON.stringify([
    "stale",
    job.id,
    draft?.id ?? null,
    resume?.updatedAt ?? null,
    staleReason,
    writeRequested === job.id,
  ]);
  const aggressiveNoticeKey = JSON.stringify([
    "aggressive-approval",
    job.id,
    draft?.id ?? null,
    resume?.updatedAt ?? null,
    effectiveApplication?.reason ?? null,
  ]);
  const loadErrorKey = displayed.loadError
    ? JSON.stringify(["load-error", job.id, displayed.loadError])
    : null;
  const failureNoticeKey = resumeFailureNoticeKey(resume);

  const run = async (work: () => Promise<StoredResume | null>) => {
    setBusy(true);
    try {
      const next = await work();
      if (next) await view.refresh();
      return next;
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const requestResume = () =>
    run(async () => {
      const result = await window.nestor.resumes.run("rewrite_resume", {
        jobId: job.id,
        ...(resume?.state === "failed" && resume.failedAt
          ? { expectedFailedAt: resume.failedAt }
          : {}),
      });
      // A first write returns null until the writer takes the job.
      setWriteRequested(job.id);
      return result;
    });

  const changeLevel = async (next: ResumeLevel) => {
    if (next === level) return;
    try {
      await view.flush();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return;
    }
    const wasApproved = approved;
    setPendingLevel(next);
    const changed = await run(() =>
      window.nestor.resumes.run("set_resume_level", {
        jobId: job.id,
        level: next,
      }),
    ).finally(() => setPendingLevel(null));
    if (!changed) return;
    if (changed.state === "queued") setWriteRequested(job.id);
    showToast({
      id: `resume-level-${job.id}`,
      title:
        next === "original"
          ? "Using your original resume"
          : `Rewriting the ${LEVEL_LABEL[next]} resume…`,
      ...(wasApproved
        ? {
            description:
              "Its approval comes off until you approve the new one.",
          }
        : {}),
      ...(changed.levelChangeId
        ? {
            action: {
              label: "Undo",
              onClick: () =>
                void run(() =>
                  window.nestor.resumes.run("undo_resume_level", {
                    jobId: job.id,
                    changeId: changed.levelChangeId!,
                  }),
                ).then((undone) => {
                  if (undone) void view.refresh();
                }),
            },
          }
        : {}),
    });
  };

  const download = async (format: "pdf" | "docx") => {
    if (exportingFormat !== null) return;
    setExportingFormat(format);
    try {
      await view.flush();
      const { outputPath } =
        format === "docx"
          ? await window.nestor.resumes.exportDocx(job.id)
          : await window.nestor.resumes.exportPdf(job.id);
      showToast(
        outputPath
          ? savedFileToast(
              format === "docx"
                ? "Saved your Word resume"
                : "Saved your resume PDF",
              outputPath,
              showToast,
            )
          : { title: "Download cancelled. Nothing was saved." },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setExportingFormat(null);
    }
  };

  const regenerateWithNote = async (note: string): Promise<boolean> => {
    const trimmed = note.trim();
    if (!trimmed || !draft) return false;
    const targetJobId = job.id;
    try {
      await view.flush();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return false;
    }
    setRegeneratingJobId(targetJobId);
    const updated = await run(async () => {
      let currentResume = resume;
      let currentDraft = draft;
      try {
        const fresh = await window.nestor.resumes.run("get_resume", {
          jobId: targetJobId,
        });
        if (fresh?.resume?.draft) {
          currentResume = fresh.resume;
          currentDraft = fresh.resume.draft;
        }
      } catch {
        // Fall back to the in-memory draft if get_resume is unavailable.
      }
      const notedDraft = attachUserRewriteNoteToDraft(currentDraft, trimmed);
      if (currentResume) {
        await window.nestor.resumes.run("save_resume", {
          jobId: targetJobId,
          draft: notedDraft,
          expectedUpdatedAt: currentResume.updatedAt,
          allowRemoval: true,
        });
      }
      const rewritten = await window.nestor.resumes.run("rewrite_resume", {
        jobId: targetJobId,
      });
      if (rewritten?.state === "queued") setWriteRequested(targetJobId);
      return rewritten;
    }).finally(() =>
      setRegeneratingJobId((current) =>
        current === targetJobId ? null : current,
      ),
    );
    if (updated) {
      showToast({
        id: `resume-note-${targetJobId}`,
        title: "Regenerating resume with your note…",
        description: trimmed,
      });
      return true;
    }
    return false;
  };
  // The header's employer and place in full, for the hover on a cut line.
  const whereText = [job.company, job.location].filter(Boolean).join(" · ");

  return (
    <section
      aria-label={`Resume for ${job.title}`}
      data-job-detail-id={job.id}
      data-resume-job-id={job.id}
      ref={detailRef}
      data-resume-mode={draft ? mode : undefined}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey
        )
          return;
        const target = event.target;
        const inDialog =
          target instanceof HTMLElement &&
          Boolean(target.closest('[role="dialog"]'));
        if (inDialog) return;
        const inEditable =
          isEditableShortcutTarget(target) ||
          (target instanceof HTMLElement &&
            Boolean(target.closest(ASSISTANT_PANEL)));
        const key = event.key.toLowerCase();
        // Quiet single-key reading shortcuts when not typing in a field:
        // 1=Resume, 2=Edit, 3=Changes, 4=Cover letter, A=Approve.
        if (
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !inEditable &&
          draft &&
          !writing
        ) {
          if (key === "1") {
            event.preventDefault();
            chooseView("read");
            return;
          }
          if (key === "2") {
            event.preventDefault();
            chooseView("edit");
            return;
          }
          if (key === "3") {
            event.preventDefault();
            chooseView("changes");
            return;
          }
          if (key === "4" && letterReady) {
            event.preventDefault();
            setExpandedReview(null);
            setLetterOpen(true);
            return;
          }
          if (
            key === "a" &&
            !event.repeat &&
            canApprove &&
            !busy &&
            !props.approving &&
            !props.approvingAndApplying &&
            !props.applying
          ) {
            event.preventDefault();
            props.onApprove();
            return;
          }
        }
        if (
          !draft ||
          busy ||
          !ready ||
          writing ||
          !(event.metaKey || event.ctrlKey)
        )
          return;
        // Revision notes and uncommitted review fields have their own native undo.
        if (
          target instanceof HTMLElement &&
          target.matches("input, textarea, [contenteditable=true]") &&
          !target.dataset.resumeEditorTarget
        )
          return;
        if (key !== "z" && !(event.ctrlKey && key === "y")) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey || key === "y") view.redo?.();
        else view.undo?.();
      }}
      // The one detail frame (Find jobs, Applications, Needs you share it):
      // a bordered panel, with the paper's desk as the only level inside.
      // `gap-1` (4px) preserves S3 >= 4px clearance between the action buttons,
      // the notice hairline, and the paper desk. Keep all 4px of vertical
      // frame padding above the title so paper height stays unchanged (D4).
      className={cn(
        "@container/resume surface-panel-shell flex h-full min-h-0 min-w-0 flex-col gap-1 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) px-3 pt-1",
      )}
      id={detailId}
    >
      {/* Two lines, each with one job. The title has the whole first line
          (up to two lines, never a third), with the way back at its start
          in a stacked sheet. The second holds the employer and place at the
          start and the quiet utilities at the end, so a long title never
          cuts the company before the location. Controls use the named 32px
          toolbar box; no descendant height overrides. */}
      <header className="flex min-w-0 flex-col">
        {/* Centred, so "Back to the list" sits on the title's line (a
            one-line title) or midway beside two, never a few pixels low. */}
        <div className="flex min-w-0 items-center gap-2 [&>[data-detail-sheet-back]]:-ml-2 [&>[data-detail-sheet-back]]:border-b-0 [&>[data-detail-sheet-back]]:p-0">
          {props.onBack && !reviewing ? (
            <DetailSheetBack onBack={props.onBack} />
          ) : null}
          <h2
            className="line-clamp-2 min-w-0 flex-1 break-words font-display text-(length:--text-title) leading-5 text-(--text-headline)"
            title={job.title}
          >
            {job.title}
          </h2>
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <p className="flex min-w-0 flex-1 items-baseline text-sm text-foreground-soft">
            {/* The employer is never cut before the place: the location
                gives way first. */}
            {job.company ? (
              props.onFilterCompany ? (
                <button
                  className="-my-0.5 inline-flex min-h-6 min-w-6 max-w-full shrink-0 items-center truncate rounded-(--radius-small) font-medium text-foreground underline-offset-2 hover:underline focus-ring"
                  data-detail-company
                  data-filter-company-trigger
                  onClick={() => props.onFilterCompany?.(job.company)}
                  title={`Show all shortlisted jobs from ${job.company}`}
                  type="button"
                >
                  {job.company}
                </button>
              ) : (
                <HintTip content={whereText}>
                  <span
                    className="max-w-full shrink-0 truncate font-medium text-foreground"
                    data-detail-company
                  >
                    {job.company}
                  </span>
                </HintTip>
              )
            ) : null}
            {job.company && job.location ? (
              <span aria-hidden="true" className="shrink-0 px-1.5">
                ·
              </span>
            ) : null}
            {job.location ? (
              // Cut first when the line is short: the hover says it whole (D3).
              <HintTip content={whereText}>
                <span className="min-w-0 truncate text-foreground-muted">
                  {job.location}
                </span>
              </HintTip>
            ) : null}
          </p>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {/* Autosave says so quietly at the start of the utilities. Its
                room is held, so a burst of typing moves nothing. */}
            <span className="inline-grid shrink-0 text-xs text-foreground-muted">
              <span
                aria-hidden="true"
                className="invisible col-start-1 row-start-1"
              >
                Saving…
              </span>
              <span
                aria-live="polite"
                className="col-start-1 row-start-1"
                data-resume-save-status
              >
                {displayed.saveStatus !== "failed" &&
                (displayed.dirty || displayed.saveStatus === "saving")
                  ? "Saving…"
                  : null}
              </span>
            </span>
            {draft && !writing ? (
              <>
                <Button
                  aria-label="Undo resume edit"
                  disabled={busy || !view.undo}
                  onClick={() => view.undo?.()}
                  size="icon-xs"
                  title={`Undo resume edit (${modShortcut("Z")})`}
                  type="button"
                  variant="ghost"
                >
                  <Undo2 aria-hidden />
                </Button>
                <Button
                  aria-label="Redo resume edit"
                  disabled={busy || !view.redo}
                  onClick={() => view.redo?.()}
                  size="icon-xs"
                  title={`Redo resume edit (${modShortcut("Shift + Z")})`}
                  type="button"
                  variant="ghost"
                >
                  <Redo2 aria-hidden />
                </Button>
                <span
                  aria-hidden="true"
                  className="mx-1 h-4 w-px shrink-0 bg-(--surface-panel-border)"
                />
              </>
            ) : null}
            {(Boolean(draft) || !onDemand || effectiveApplication) && (
              <ShortlistJobDetailsButton
                key={job.id}
                job={job}
                postingResult={postingResult}
              />
            )}
            {/* Icon only below 56rem (the 1280 split), so the second line
                never crowds the employer or wraps. */}
            <Button
              aria-label="Open the listing"
              onClick={() => openUrlInJobFinderBrowser(job.url)}
              size="xs"
              title="Open the listing"
              variant="ghost"
            >
              <ExternalLink aria-hidden />
              <span className="hidden @min-[56rem]/resume:inline">Listing</span>
            </Button>
            <Button
              aria-label="Move back to Find jobs"
              onClick={props.onMoveBack}
              size="xs"
              title="Move back to Find jobs"
              variant="ghost"
            >
              <ArrowLeftToLine aria-hidden />
              <span className="hidden @min-[56rem]/resume:inline">
                Move back
              </span>
            </Button>
          </div>
        </div>
        {props.bulkActive ? (
          <p className="text-xs text-foreground-muted" data-open-job-scope>
            Actions here affect only this job. Use the list for selected jobs.
          </p>
        ) : null}
      </header>

      {/* Two rows at most at 1280×720, each with one job. The first holds
          the level and its status at the start and how to look at it
          (Resume · Edit · Changes) at the end. The second holds the quiet
          document tools (letter, Export) at the start and the decision
          at the end, its one filled button always last. When the second
          fits beside the first (a page still being written has only the
          letter) it shares that line; once wrapped it spans the pane, so
          its two clusters sit at the edges instead of floating right of an
          empty start. One row that wrapped where it liked took three and
          cost the paper a fifth of the pane. */}
      <div
        className={
          reviewing
            ? "hidden"
            : "flex min-w-0 flex-col gap-1"
        }
        data-resume-toolbar
      >
        <div
          className="flex min-w-0 flex-wrap items-center gap-2"
          data-resume-toolbar-row="view"
        >
          <SegmentedControl<ResumeLevel | "">
            className="max-w-full"
            key={`level:${job.id}`}
            label="Resume level"
            onValueChange={(next) => next && void changeLevel(next)}
            options={LEVELS.map((value) => ({
              value,
              // The hint covers the whole segment (its padding included).
              label: (
                <HintTip content={LEVEL_CHOICE_HINT[value]} side="bottom">
                  <span className="-mx-2 inline-flex h-full items-center px-2">
                    {LEVEL_LABEL[value]}
                  </span>
                </HintTip>
              ),
              disabled: busy,
            }))}
            size="xs"
            value={level ?? ""}
          />
          {/* A failed save is not a passing state: its reason and its two
              ways out stay in this row until the person picks one. */}
          {displayed.saveStatus === "failed" ? (
            <span className="text-xs text-foreground-muted">
              {displayed.saveError}
            </span>
          ) : null}
          {displayed.saveStatus === "failed" && (
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => void view.saveMyEdits()}
              >
                Save my edits
              </Button>
              <Button size="xs" variant="ghost" onClick={view.loadSaved}>
                Load saved resume
              </Button>
            </div>
          )}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {/* Read or edit sits in this row, not a row of its own, so a
                sheet at 1024 gives that height to the paper. While the page
                is written its room is held (not drawn: nothing to edit yet),
                so the page that arrives lands where the skeleton was. */}
            {writing && level !== "original" && pendingLevel !== "original" ? (
              <div
                aria-hidden="true"
                className={cn(
                  "invisible",
                  !explicitMode && "@min-[88rem]/resume:hidden",
                )}
                inert
              >
                <SegmentedControl<ResumeViewMode>
                  label="Read or edit the resume"
                  onValueChange={() => undefined}
                  options={RESUME_VIEW_MODE_OPTIONS}
                  size="xs"
                  value={mode}
                />
              </div>
            ) : draft ? (
              <SegmentedControl<ResumeViewMode | "changes" | "letter">
                className="max-w-full"
                data-resume-view-tabs
                label="Read or edit the resume"
                onValueChange={(next) => {
                  if (next === "letter") {
                    setExpandedReview(null);
                    setLetterOpen(true);
                  } else chooseView(next);
                }}
                options={[
                  ...RESUME_VIEW_MODE_OPTIONS.map((option, index) => ({
                    ...option,
                    title: `${option.label} (${index + 1})`,
                  })),
                  {
                    value: "changes",
                    label: diffSummary.totalChanges
                      ? `Changes (${diffSummary.totalChanges})`
                      : "Changes",
                    title: "Review changes from your base profile (3)",
                  },
                  // The letter is one more way to look at this application,
                  // so it sits in the same strip: pressed while open, and
                  // Resume, Edit or Changes takes the pane back.
                  ...(letterReady
                    ? [
                        {
                          value: "letter" as const,
                          label: (
                            <HintTip
                              content={
                                letterIsSaved
                                  ? sendsAutomatically
                                    ? "Saved cover letter attached: Apply sends it with this application. Open to read or edit it."
                                    : "Saved cover letter attached for your review. Open to read or edit it."
                                  : "Write a cover letter for this job"
                              }
                              shortcut="4"
                            >
                              <span
                                className="-mx-2 inline-flex h-full items-center gap-1.5 px-2"
                                data-cover-letter-saved={letterIsSaved ? "true" : "false"}
                                data-cover-letter-toggle
                              >
                                Cover letter
                                {letterIsSaved ? (
                                  <span
                                    aria-hidden="true"
                                    className="size-1.5 shrink-0 rounded-full bg-primary"
                                    data-cover-letter-dot
                                  />
                                ) : null}
                              </span>
                            </HintTip>
                          ),
                          ...(letterIsSaved
                            ? { ariaLabel: "Cover letter, saved" }
                            : {}),
                        },
                      ]
                    : []),
                ]}
                size="xs"
                value={showLetter ? "letter" : showChanges ? "changes" : mode}
              />
            ) : null}
          </div>
        </div>
        {/* The action row is one line at the 1280 split and wider: export
            is one menu, so letter, recheck and both approvals fit beside
            each other. Only a very narrow sheet may fold it. */}
        <div
          className="flex min-w-0 max-w-full flex-wrap items-center gap-2 @min-[40rem]/resume:flex-nowrap"
          data-resume-toolbar-row="actions"
        >
          {/* Document tools are ghost: they sit beside the decision without
              four outlined boxes competing with it. */}
          <div
            className="flex min-w-0 flex-wrap items-center gap-0.5 empty:hidden @min-[40rem]/resume:flex-nowrap"
            // The job and the status this pane shows for it, for checks
            // that hold it against the job's row.
            data-resume-pane-job={job.id}
            data-resume-pane-status={status.label}
            data-resume-toolbar-tools
          >
            {/* What happened to this application sits with the decision
                it is about, never inside the level switcher where it read
                as a fifth level. */}
            <RowStatusMark
              key={`${status.tone}:${status.label}`}
              label={status.label}
              tone={status.tone}
            />
            {letterReady && !draft ? (
              <CoverLetterToggle
                onToggle={() => {
                  setExpandedReview(null);
                  setLetterOpen((open) => !open);
                }}
                open={showLetter}
                saved={letterSaved?.jobId === job.id && letterSaved.saved}
              />
            ) : null}
            {draft ? (
              <ResumeExportMenu
                busy={busy}
                exportingFormat={exportingFormat}
                onExport={(format) => void download(format)}
              />
            ) : level === "original" && pendingLevel === null ? (
              // Original sends the imported file itself, so the file action
              // opens that file instead of drawing a PDF of it.
              <Button
                disabled={!originalFile.file}
                onClick={() => void originalFile.open()}
                size="toolbar"
                title={originalFile.file?.fileName}
                variant="ghost"
              >
                <FileText aria-hidden />
                Open file
              </Button>
            ) : null}
            {(resume?.state === "failed" && !applyHasTakenOver) || paused ? (
              <Button
                disabled={busy || props.applying}
                onClick={() => void requestResume()}
                size="toolbar"
                variant="outline"
              >
                <RotateCcw aria-hidden />
                {postingResult || recoverableRead
                  ? "Recheck posting"
                  : resume?.failure?.kind === "ai_access"
                    ? "Try again"
                    : "Write again"}
              </Button>
            ) : null}
          </div>
          <div
            className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden @min-[40rem]/resume:flex-nowrap"
            data-resume-toolbar-decision
            key={job.id}
          >
            {waitingForAi ? (
              <Button
                onClick={() =>
                  void navigate(`/job-finder/applications?jobId=${job.id}`)
                }
                size="toolbar"
              >
                Open in Applications
              </Button>
            ) : failedApply && !(needsAggressiveApproval && ready) ? (
              <>
                <Button
                  onClick={() =>
                    openUrlInJobFinderBrowser(applicationPageUrl(job))
                  }
                  size="toolbar"
                  title="Open the application page and apply yourself"
                  variant="outline"
                >
                  <ExternalLink aria-hidden />
                  Apply by hand
                </Button>
                <Button
                  disabled={props.applying}
                  onClick={props.onApply}
                  pending={props.applying}
                  size="toolbar"
                >
                  <RotateCcw aria-hidden />
                  Try again
                </Button>
              </>
            ) : effectiveApplication?.lane === "ready" ? (
              <Button
                onClick={() => {
                  const id = effectiveApplication.id;
                  if (id)
                    void openPreparedApplication(id, showToast).catch(
                      (error: unknown) =>
                        showToast({
                          title: describeError(error),
                          tone: "warning",
                        }),
                    );
                }}
                size="toolbar"
              >
                Review and send
              </Button>
            ) : effectiveApplication?.lane === "needs_you" ||
              effectiveApplication?.lane === "parked" ? (
              <OpenApplicationNeed
                applicationId={effectiveApplication.id}
                jobId={job.id}
                label="Answer in Needs you"
              />
            ) : effectiveApplication && !failedApply ? (
              <Button
                onClick={() =>
                  void navigate(`/job-finder/applications?jobId=${job.id}`)
                }
                size="toolbar"
                variant="outline"
              >
                Open in Applications
              </Button>
            ) : approved || (canApply && !ready && !writing) ? (
              <Button
                disabled={
                  busy ||
                  props.applying ||
                  props.approving ||
                  props.approvingAndApplying
                }
                onClick={props.onApply}
                pending={props.applying}
                size="toolbar"
                variant={approved || props.bulkActive ? "outline" : "primary"}
              >
                {applyLabel}
              </Button>
            ) : writing && !props.approving ? null : (
              // While the page is still being written there is nothing to
              // approve or send: the status beside the level says so, and the
              // buttons arrive with the page. A written resume can be applied
              // with as it is; approving it stays the person's own marker.
              <>
                <HintTip
                  content={
                    canApprove
                      ? needsAggressiveApproval
                        ? `Confirm this exact Aggressive draft after reviewing its proposed assumptions. Stays open on this draft. ${approveShortcutHint}`
                        : `Approve — stays open on this draft. ${approveShortcutHint}`
                      : cannotApproveTitle
                  }
                  shortcut={canApprove ? "A" : undefined}
                >
                <Button
                  disabled={
                    !canApprove ||
                    props.applying ||
                    props.approving ||
                    Boolean(props.approvingAndApplying)
                  }
                  onClick={props.onApprove}
                  pending={props.approving}
                  size="toolbar"
                  variant={
                    !props.onApproveAndApply &&
                    (canApprove || props.approving) &&
                    !props.bulkActive
                      ? "primary"
                      : "outline"
                  }
                >
                  {/* The level being approved is named on the button, so the
                    person never approves a level they did not mean. */}
                  {`Approve ${shownLevel ? LEVEL_LABEL[shownLevel] : "resume"}`}
                  {canApprove && !props.bulkActive ? (
                    <kbd
                      aria-hidden="true"
                      className="ml-0.5 rounded-(--radius-small) border border-current/45 px-1 font-sans text-(length:--text-tiny)"
                    >
                      A
                    </kbd>
                  ) : null}
                </Button>
                </HintTip>
                {props.onApproveAndApply ? (
                  <HintTip
                    content={
                      canApprove
                        ? sendsAutomatically
                          ? "Approve this draft and queue Apply right away"
                          : "Approve this draft and fill the form for your review. You press Send."
                        : cannotApproveTitle
                    }
                    shortcut={canApprove ? approveShortcut : undefined}
                  >
                  <Button
                    disabled={
                      !canApprove ||
                      props.approving ||
                      Boolean(props.approvingAndApplying) ||
                      props.applying
                    }
                    onClick={props.onApproveAndApply}
                    pending={Boolean(props.approvingAndApplying)}
                    size="toolbar"
                    variant={
                      (canApprove || props.approvingAndApplying) &&
                      !props.bulkActive
                        ? "primary"
                        : "outline"
                    }
                  >
                    {approveAndApplyLabel}
                    {canApprove && !props.bulkActive ? (
                      <kbd
                        aria-hidden="true"
                        className="ml-0.5 rounded-(--radius-small) border border-current/45 px-1 font-sans text-(length:--text-tiny)"
                      >
                        {approveShortcut}
                      </kbd>
                    ) : null}
                  </Button>
                  </HintTip>
                ) : canApprove && !needsAggressiveApproval ? (
                  <Button
                    disabled={
                      props.applying ||
                      props.approving ||
                      props.approvingAndApplying
                    }
                    onClick={props.onApply}
                    pending={props.applying}
                    size="toolbar"
                    title={
                      sendsAutomatically
                        ? "Apply to this job with the current resume"
                        : "Fill the form with the current resume for your review"
                    }
                    variant={props.bulkActive ? "outline" : "primary"}
                  >
                    {applyLabel}
                  </Button>
                ) : null}
              </>
            )}
            {waitingForApproval && ready ? (
              <Button
                disabled={!canApprove || props.approving || props.applying}
                onClick={props.onApprove}
                pending={props.approving}
                size="toolbar"
                title="Approve this exact draft for your existing application"
              >
                Approve Aggressive
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {/* The job's notes, rendered as ONE calm full-width line (+N more
          disclosure when 2+ notices are active) so notices never truncate
          mid-word into a 2×2 wall and the paper keeps >= 57% vh at 1280×720.
          When a clean ready draft has no warning notices, keep one quiet
          single-line readiness bar so switching across mixed jobs never shifts
          the resume paper vertically. */}
      {(() => {
        const noticeItems = buildResumeNoticeItems({
          job,
          resume,
          draft,
          level,
          ready,
          writing,
          reviewing,
          paused,
          onDemand,
          busy,
          applying: props.applying,
          canApply,
          showChanges,
          needsAggressiveApproval,
          waitingForApproval,
          failedApply,
          waitingForAi,
          stopReason,
          application: effectiveApplication,
          applyHasTakenOver: Boolean(applyHasTakenOver),
          employerNeedsYou,
          eligibilityNote: effectiveEligibilityNote,
          staleQueued,
          staleReason,
          writeRequestedForJob: writeRequested === job.id,
          loadError: displayed.loadError,
          isDismissed: notices.isDismissed,
          dismiss: notices.dismiss,
          aggressiveNoticeKey,
          employerNoticeKey,
          staleNoticeKey,
          failureNoticeKey,
          loadErrorKey,
          onChooseChanges: () => chooseView("changes"),
          onOpenNeedsYouEmployer: (company) =>
            void navigate(
              `/job-finder/actions?employer=${encodeURIComponent(company)}`,
            ),
          onOpenNeedsYou: () => void navigate("/job-finder/actions"),
          onOpenAiSettings: () => void navigate(JOB_FINDER_SETTINGS_AI_HREF),
          onRequestResume: () => void requestResume(),
          onRestorePrevious:
            resume?.previousLevel && resume.levelChangeId
              ? () =>
                  void run(() =>
                    window.nestor.resumes.run("undo_resume_level", {
                      jobId: job.id,
                      changeId: resume.levelChangeId!,
                    }),
                  )
              : undefined,
          onRefresh: () => void view.refresh(),
        });
        const lane = effectiveApplication?.lane;
        // A send Nestor is still settling itself is work in progress like
        // any other; only one the person can settle asks them to check.
        const steadyText =
          lane === "unconfirmed"
            ? "Send unconfirmed — check the site or mailbox in Applications before applying again."
            : lane === "ready"
              ? "Application prepared and ready to review in Applications."
              : lane === "needs_you" || lane === "parked"
                ? "Application waiting on your answer in Needs you."
                : lane === "working"
                  ? "Application in progress — follow it in Applications."
                  : effectiveApplication?.reason === "closed"
                    ? "This posting is closed."
                    : `${shownLevel ? LEVEL_LABEL[shownLevel] : "Resume"} draft ready to apply.`;
        const items =
          noticeItems.length > 0
            ? noticeItems
            : draft && !reviewing && ready && !writing
              ? [
                  {
                    id: `steady:${job.id}`,
                    text: steadyText,
                    tone: "neutral" as const,
                  },
                ]
              : noticeItems;
        return <CompactNoteStrip items={items} key={`notes:${job.id}`} />;
      })()}

      {!draft && !notices.isDismissed(failureNoticeKey) ? (
        <ResumeFailureNotice
          applyHasTakenOver={Boolean(applyHasTakenOver)}
          {...(failureNoticeKey
            ? { onDismiss: () => notices.dismiss(failureNoticeKey) }
            : {})}
          busy={busy || props.applying}
          canApply={canApply}
          hasApplication={Boolean(effectiveApplication)}
          onOpenAiSettings={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}
          onOpenNeedsYou={() => void navigate("/job-finder/actions")}
          onRestorePrevious={
            resume?.previousLevel && resume.levelChangeId
              ? () =>
                  void run(() =>
                    window.nestor.resumes.run("undo_resume_level", {
                      jobId: job.id,
                      changeId: resume.levelChangeId!,
                    }),
                  )
              : undefined
          }
          paused={paused}
          resume={resume}
        />
      ) : null}

      <ShortlistedCoverLetter
        job={job}
        onSavedChange={onLetterSavedChange}
        open={showLetter}
      />
      {/* Kept while the letter is open, hidden, so the page and the editor
          come back as they were. Intentionally not keyed per job so
          ResumePreview stays mounted across job switches (preserving useDesk
          zoom/width and PreviewFrames double-buffered iframe swaps); child
          panes that hold per-job state key themselves. */}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col empty:hidden",
          showLetter && "hidden",
        )}
        data-resume-content
      >
        {writing && level !== "original" && pendingLevel !== "original" ? (
          // The written page's frame, kept while it is written, so the page
          // that arrives lands where the skeleton was.
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <ResumePaperSkeleton label={writingLabel} />
          </div>
        ) : draft ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex min-h-0 flex-1 gap-4">
              {mode === "edit" || (wideEditor && !explicitMode && !reviewing) ? (
                <ResumeEditor
                  className={cn(
                    !explicitMode && !reviewing && "@min-[88rem]/resume:flex",
                    mode === "read" && "hidden",
                  )}
                  disabled={busy || writing}
                  draft={draft}
                  focusRequest={editorRequest}
                  key={reviewKey}
                  onActiveTargetChange={(targetId) =>
                    setActiveTarget({ reviewKey, targetId })
                  }
                  onChange={view.edit}
                  templates={displayed.templates}
                />
              ) : null}
              <div
                data-resume-pane="read"
                className={cn(
                  "flex min-h-0 min-w-0 flex-1 gap-3",
                  !explicitMode && "@min-[88rem]/resume:flex",
                  mode === "edit" && "hidden",
                )}
              >
                <div
                  className={cn(
                    "min-h-0 min-w-0 flex-1",
                    reviewing
                      ? "hidden"
                      : showChanges
                      ? "hidden @min-[62rem]/resume:flex @min-[88rem]/resume:hidden @min-[112rem]/resume:flex"
                      : "flex",
                  )}
                >
                  <ResumePreview
                    error={displayed.previewError}
                    label={`${resumeName} for ${job.title}`}
                    onRetry={view.redraw}
                    onSelectTarget={
                      draft && !writing && !busy ? editFromPreview : undefined
                    }
                    onStagedReady={promoteStaged}
                    preview={displayed.preview}
                    scrollKey={job.id}
                    // The outline marks the field open in the editor, so it
                    // shows only while the editor is beside the page; back
                    // in Resume it no longer sits stuck around a line.
                    selectedTargetId={
                      wideEditor && !explicitMode && !reviewing
                        ? selectedTargetId
                        : null
                    }
                    stagedHtml={stagedHtml}
                  />
                </div>
                {showChanges ? (
                  <ResumeDiffPanel
                    baseProfile={baseProfile}
                    className={cn(
                      "min-w-0 flex-1",
                      !reviewing && "@min-[62rem]/resume:w-96 @min-[62rem]/resume:flex-none @min-[88rem]/resume:w-auto @min-[88rem]/resume:flex-1 @min-[112rem]/resume:w-96 @min-[112rem]/resume:flex-none",
                    )}
                    expanded={reviewing}
                    onExpandChange={(open) => setExpandedReview(open ? reviewKey : null)}
                    reviewActions={
                      reviewing && ready ? (
                        <>
                          <RowStatusMark
                            key={`${status.tone}:${status.label}`}
                            label={status.label}
                            tone={status.tone}
                          />
                          {waitingForApproval ? (
                            <Button
                              disabled={
                                !canApprove || props.approving || props.applying
                              }
                              onClick={props.onApprove}
                              pending={props.approving}
                              size="toolbar"
                              title="Approve this exact draft for your existing application"
                            >
                              Approve Aggressive
                            </Button>
                          ) : !approved &&
                            (!effectiveApplication ||
                              (failedApply && needsAggressiveApproval)) ? (
                            <>
                              <Button
                                disabled={
                                  !canApprove ||
                                  props.applying ||
                                  props.approving ||
                                  Boolean(props.approvingAndApplying)
                                }
                                onClick={props.onApprove}
                                pending={props.approving}
                                size="toolbar"
                                title={
                                  needsAggressiveApproval
                                    ? "Confirm this exact Aggressive draft after reviewing its proposed assumptions"
                                    : "Approve this resume and move it to Approved"
                                }
                                variant={
                                  !props.onApproveAndApply && !props.bulkActive
                                    ? "primary"
                                    : "outline"
                                }
                              >
                                {`Approve ${shownLevel ? LEVEL_LABEL[shownLevel] : "resume"}`}
                              </Button>
                              {props.onApproveAndApply ? (
                                <Button
                                  disabled={
                                    !canApprove ||
                                    props.approving ||
                                    Boolean(props.approvingAndApplying) ||
                                    props.applying
                                  }
                                  onClick={props.onApproveAndApply}
                                  pending={Boolean(props.approvingAndApplying)}
                                  size="toolbar"
                                  variant={
                                    needsAggressiveApproval &&
                                    (canApprove || props.approvingAndApplying) &&
                                    !props.bulkActive
                                      ? "primary"
                                      : "outline"
                                  }
                                >
                                  {approveAndApplyLabel}
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                        </>
                      ) : null
                    }
                    disabled={busy || writing}
                    draft={draft}
                    key={`${job.id}:${draft.id}`}
                    level={level}
                    onChange={view.edit}
                    onRegenerateWithNote={regenerateWithNote}
                    regenerating={isRegeneratingWithNote}
                  />
                ) : null}
              </div>
            </div>
          </div>
        ) : postingResult ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <ShortlistJobDetails
              key={job.id}
              job={job}
              postingResult={postingResult}
            />
            {level === "original" ? (
              <OriginalResumeFile state={originalFile} />
            ) : null}
          </div>
        ) : level === "original" ? (
          <OriginalResumeFile state={originalFile} />
        ) : paused || resume?.state === "failed" ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <ShortlistJobDetails key={job.id} job={job} />
          </div>
        ) : onDemand && (!effectiveApplication || waitingForApproval) ? (
          <div
            className="min-h-0 flex-1 overflow-auto overscroll-contain border-t border-(--surface-panel-border) pb-3"
            data-resume-on-demand
            key={job.id}
          >
            {!staleQueued ? (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-(--surface-panel-border) py-3">
                <p
                  className="min-w-44 flex-1 text-sm text-foreground-soft"
                  role="status"
                >
                  {writeRequested === job.id
                    ? "Resume requested. You can review it here when it’s ready."
                    : shownLevel === "aggressive"
                      ? "Aggressive resumes require your review and approval before Apply can use them. Write the draft here to review its proposed assumptions first."
                      : shownLevel
                        ? `Nestor will write the ${resumeName} when you apply. You can also review it first.`
                        : "Apply uses your default resume level from Settings."}
                </p>
                {writeRequested !== job.id ? (
                  <Button
                    disabled={busy || props.applying}
                    onClick={() => void requestResume()}
                    size="toolbar"
                    variant="outline"
                  >
                    {shownLevel ? "Write resume now" : "Prepare resume now"}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <ShortlistJobDetails job={job} />
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * The resume pane while its job loads: header, level control and a blank
 * page, where the loaded ones land.
 */
function ResumePaneSkeleton(props: { onBack?: (() => void) | undefined }) {
  const detailId = useListDetailRegionId();
  return (
    <section
      aria-busy="true"
      aria-label="Resume"
      className="surface-panel-shell flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
      data-resume-pane-skeleton
      id={detailId}
    >
      {/* A sheet that opens while its resume is read has its way back
          from the first frame: focus lands on it, never on the page. */}
      {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        <div className="grid gap-1">
          <div className="flex min-h-[1lh] items-center text-(length:--text-title)">
            <span className="skeleton block h-[0.8em] w-1/2" />
          </div>
          <div className="flex min-h-[1lh] items-center text-sm">
            <span className="skeleton block h-[0.8em] w-1/3" />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="skeleton block h-8 w-72" />
          <span className="skeleton ml-auto block h-8 w-24" />
        </div>
        <ResumePaperSkeleton label="Opening the resume…" />
      </div>
    </section>
  );
}
