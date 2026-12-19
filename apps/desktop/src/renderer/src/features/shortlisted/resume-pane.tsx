import {
  applicationPageUrl,
  ResumeViewModeSchema,
  RESUME_VIEW_MODE_OPTIONS,
  writesResumesOnShortlist,
  type EmployerNeedsYouSummary,
  type ResumeViewMode,
  type ResumeLevel,
  type ShortlistedApplication,
  type StoredResume,
} from "@nestor/contracts";
import {
  Download,
  ExternalLink,
  FileText,
  RotateCcw,
  Undo2,
  Redo2,
  ArrowLeftToLine,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useToast } from "@renderer/components/ui/toast";
import { openUrlInJobFinderBrowser } from "@renderer/features/job-finder/components/open-outside-links";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import {
  DetailSheetBack,
  EmptyPane,
  type BesideList,
  ListReadError,
  modShortcut,
  useListDetailRegionId,
} from "@renderer/features/job-lists";
import { cn } from "@renderer/lib/cn";
import { useDetailSwitchMotion } from "@renderer/lib/motion";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { ApplicationStopReason } from "./application-stop-reason";
import { OpenApplicationNeed } from "../needs-you/open-application-need";
import {
  ShortlistJobDetails,
  ShortlistJobDetailsButton,
} from "./shortlist-job-details";

import { ResumeDiffPanel } from "./resume-diff-panel";
import {
  attachUserRewriteNoteToDraft,
  computeResumeBaseDiff,
  type ResumeBaseProfile,
} from "./resume-diff";
import { ResumeEditor, type ResumeEditorFocusRequest } from "./resume-editor";
import { CompactNote, CompactNoteStrip } from "./compact-note";
import {
  coverLetterAvailable,
  CoverLetterToggle,
  ShortlistedCoverLetter,
} from "./shortlisted-cover-letter";
import { aiAccessWait } from "../applications/ai-access-wait";
import {
  ResumeFailureNotice,
  resumeFailureNoticeKey,
} from "./resume-failure-notice";
import {
  ResumeNoticeDismissButton,
  useResumeNoticeDismissals,
} from "./resume-notice-dismissal";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../job-finder/lib/job-finder-route-hrefs";
import {
  ResumePaperSkeleton,
  ResumePreview,
  type ResumePreviewTarget,
} from "./resume-preview";
import { OriginalResumeFile, useOriginalResumeFile } from "./original-resume";
import {
  applicationBadge,
  describeResume,
  LEVEL_HINT,
  LEVEL_LABEL,
  LEVELS,
} from "./resume-format";
import { openPreparedApplication } from "@renderer/features/applications/open-application";
import { describeError, type useResume } from "./use-resume";
import { savedFileToast } from "@renderer/features/job-finder/lib/saved-file-toast";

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
  canApply?: boolean | undefined;
  /** Apply's open work on this job, which replaces Apply while it runs. */
  application?: ShortlistedApplication | null;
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
}) {
  const { view } = props;
  const { job, resume } = view;
  // A rewrite can retain the previous level's draft for Undo. Only a
  // finished draft supports editing and export at the selected level.
  const draft = resume?.state === "ready" || view.dirty ? view.draft : null;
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
  const diffSummary = useMemo(
    () => computeResumeBaseDiff(draft, baseProfile),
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

  const profileDefaults = useProfileResumeDefaults(
    Boolean(job && (!resume || resume.state === "queued")),
  );
  const level = resume?.level ?? profileDefaults.level;
  const originalFile = useOriginalResumeFile(level === "original");
  const [writeRequested, setWriteRequested] = useState<number | null>(null);
  const unwritten = !resume || resume.state === "queued";
  useEffect(() => {
    if (!unwritten || writeRequested !== job?.id) setWriteRequested(null);
  }, [unwritten, job?.id, writeRequested]);
  // Another job's resume settles into the pane rather than snapping in.
  const detailRef = useRef<HTMLElement>(null);
  useDetailSwitchMotion(detailRef, job?.id ?? null);
  const notices = useResumeNoticeDismissals();
  // Keep row-supplied banner props matched to the displayed job while an
  // uncached switch loads so CompactNoteStrip swaps in one atomic frame
  // alongside view.job instead of shifting the paper twice.
  const lastRowPropsRef = useRef<{
    jobId: number;
    eligibilityNote: typeof props.eligibilityNote;
    application: typeof props.application;
    employerNeedsYou: typeof props.employerNeedsYou;
  } | null>(null);
  const usePreviousRowProps = Boolean(
    job && view.switching && lastRowPropsRef.current?.jobId === job.id,
  );
  const effectiveEligibilityNote = usePreviousRowProps
    ? lastRowPropsRef.current!.eligibilityNote
    : props.eligibilityNote;
  const effectiveApplication = usePreviousRowProps
    ? lastRowPropsRef.current!.application
    : props.application;
  const effectiveEmployerNeedsYou = usePreviousRowProps
    ? lastRowPropsRef.current!.employerNeedsYou
    : props.employerNeedsYou;
  if (job && !view.switching) {
    lastRowPropsRef.current = {
      jobId: job.id,
      eligibilityNote: props.eligibilityNote,
      application: props.application,
      employerNeedsYou: props.employerNeedsYou,
    };
  }

  if (!job) {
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

  // Apply's failure is said where it happened: the pane's badge, the
  // reason, and its two ways on, never a silent return to Approved.
  const failedApply =
    effectiveApplication?.status === "failed" ? effectiveApplication : null;
  const waitingForAi = failedApply && aiAccessWait(failedApply.reason);
  const ready = resume?.state === "ready";
  const approved = Boolean(resume?.approvedAt);
  const needsAggressiveApproval = level === "aggressive" && !approved;
  const waitingForApproval =
    needsAggressiveApproval &&
    (effectiveApplication?.status === "needs_you" ||
      effectiveApplication?.status === "applying");
  // On a laptop, stacked preview and review panes each showed only a
  // few lines. Give the requested view the full height. On wider screens
  // the paper remains alongside the changes.
  const letterReady = coverLetterAvailable();
  const showLetter = letterReady && letterOpen;
  const showChanges =
    mode === "read" &&
    !showLetter &&
    Boolean(draft) &&
    (preferChanges ?? needsAggressiveApproval);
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
  const canApply = props.canApply ?? (ready && !needsAggressiveApproval);
  const postingResult =
    resume?.state === "failed" ? resume.postingResult : undefined;
  const recoverableRead = resume?.state === "failed" && resume.recoverableRead;
  const applyHasTakenOver =
    recoverableRead && props.application && !failedApply;
  const paused = resume?.state === "queued" && Boolean(resume.error);
  const onDemand =
    unwritten &&
    !paused &&
    (canApply || profileDefaults.writeOnShortlist === false);
  const status =
    props.application && (failedApply || unwritten || recoverableRead)
      ? { ...applicationBadge(props.application), detail: null }
      : describeResume(resume, canApply, onDemand);
  const isRegeneratingWithNote = regeneratingJobId === job.id;
  // Being written (or rewritten at another level): the page is a skeleton
  // that names the level, and Approve waits for the page.
  const writing =
    pendingLevel !== null ||
    isRegeneratingWithNote ||
    (unwritten && !paused && !onDemand && !props.application) ||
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
    resume?.state === "queued" ? (view.draft?.staleReason ?? null) : null;
  const staleQueued =
    onDemand && Boolean(staleReason) && !writing &&
    (!effectiveApplication || waitingForApproval);
  // The one-line notices carry their whole sentence in the tooltip.
  const employerNeedsYou = effectiveEmployerNeedsYou;
  const employerText = employerNeedsYou
    ? `${employerNeedsYou.company} already has ${employerNeedsYou.openTaskCount.toLocaleString()} unresolved Needs you ${
        employerNeedsYou.openTaskCount === 1 ? "item" : "items"
      } blocking ${employerNeedsYou.waitingApplicationCount.toLocaleString()} sibling ${
        employerNeedsYou.waitingApplicationCount === 1
          ? "application"
          : "applications"
      }. Answering once in Needs you reuses across sibling postings.`
    : "";
  const staleText =
    writeRequested === job.id
      ? "Fresh resume requested. You can review and approve it here when it’s ready."
      : staleReason
        ? `${staleReason} ${level === "aggressive" ? "Write a fresh Aggressive draft to review and approve before applying." : "Write a fresh draft now, or let Apply refresh it on demand."}`
        : level === "aggressive"
          ? "This Aggressive draft is out of date and needs a fresh write and approval before applying."
          : "This draft is out of date. Write a fresh resume now, or let Apply refresh it on demand.";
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
    props.application?.status ?? null,
  ]);
  const loadErrorKey = view.loadError
    ? JSON.stringify(["load-error", job.id, view.loadError])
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

  return (
    <section
      aria-label={`Resume for ${job.title}`}
      data-job-detail-id={job.id}
      ref={detailRef}
      data-resume-mode={draft ? mode : undefined}
      onKeyDown={(event) => {
        if (
          !draft ||
          busy ||
          !ready ||
          writing ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          !(event.metaKey || event.ctrlKey)
        )
          return;
        // Revision notes and uncommitted review fields have their own native undo.
        const target = event.target;
        if (
          target instanceof HTMLElement &&
          (target.closest('[role="dialog"]') ||
            (target.matches("input, textarea, [contenteditable=true]") &&
              !target.dataset.resumeEditorTarget))
        )
          return;
        const key = event.key.toLowerCase();
        if (key !== "z" && !(event.ctrlKey && key === "y")) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey || key === "y") view.redo?.();
        else view.undo?.();
      }}
      // The one detail frame (Find jobs, Applications, Needs you share it):
      // a bordered panel, with the paper's desk as the only level inside.
      className={cn(
        "@container/resume surface-panel-shell flex h-full min-h-0 min-w-0 flex-col gap-1 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) px-3 py-1.5",
      )}
      id={detailId}
    >
      {/* The way back sits at the start of the title line, not on a row of
          its own above it, so a stacked sheet gives that height to the
          paper. Its own hairline and padding are dropped here. */}
      {/* The pane's controls are 28px, not the page bar's 32px: header and
          toolbar each give 4px to the paper (the 2px-a-side difference is
          below what a pointer notices). */}
      <header className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 [&_[data-slot=button].h-8]:h-7 [&>[data-detail-sheet-back]]:-ml-2 [&>[data-detail-sheet-back]]:border-b-0 [&>[data-detail-sheet-back]]:p-0">
        {props.onBack && !reviewing ? (
          <DetailSheetBack onBack={props.onBack} />
        ) : null}
        <div className="min-w-40 flex-1">
          {/* In a wide pane the company sits beside the title, so the job
              takes one line above the toolbar and the paper keeps the
              height. A narrow pane keeps it on its own line. */}
          <div className="flex min-w-0 flex-col @2xl/resume:flex-row @2xl/resume:items-baseline @2xl/resume:gap-x-3">
            {/* Autosave says so beside the title, as a document editor does:
                on one line that never wraps, so a burst of typing moves
                nothing. In the toolbar row it pushed Resume/Edit · PDF ·
                Approve onto a second row for ~1 s (the editor jumped 44 px). */}
            <div className="flex min-w-0 items-baseline gap-3 @2xl/resume:max-w-[65%] @2xl/resume:shrink-0">
              <h2
                className="min-w-0 truncate font-display text-(length:--text-title) text-(--text-headline)"
                title={job.title}
              >
                {job.title}
              </h2>
              <span
                aria-live="polite"
                className="shrink-0 text-xs text-foreground-muted"
                data-resume-save-status
              >
                {view.saveStatus !== "failed" &&
                (view.dirty || view.saveStatus === "saving")
                  ? "Saving…"
                  : null}
              </span>
            </div>
            <p
              className="min-w-0 truncate text-sm text-foreground-soft"
              title={[job.company, job.location].filter(Boolean).join(" · ")}
            >
              {[job.company, job.location].filter(Boolean).join(" · ")}
            </p>
          </div>
          {props.bulkActive ? (
            <p className="text-xs text-foreground-muted" data-open-job-scope>
              Actions here affect only this job. Use the list for selected jobs.
            </p>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {draft && !writing ? (
            <>
              <Button
                aria-label="Undo resume edit"
                disabled={busy || !ready || !view.undo}
                onClick={() => view.undo?.()}
                className="size-7"
                size="icon-sm"
                title={`Undo resume edit (${modShortcut("Z")})`}
                type="button"
                variant="ghost"
              >
                <Undo2 aria-hidden />
              </Button>
              <Button
                aria-label="Redo resume edit"
                disabled={busy || !ready || !view.redo}
                onClick={() => view.redo?.()}
                className="size-7"
                size="icon-sm"
                title={`Redo resume edit (${modShortcut("Shift + Z")})`}
                type="button"
                variant="ghost"
              >
                <Redo2 aria-hidden />
              </Button>
            </>
          ) : null}
          {(!onDemand || props.application) && (
            <ShortlistJobDetailsButton
              key={job.id}
              job={job}
              postingResult={postingResult}
            />
          )}
          {/* Icon only in a narrow pane, so the title keeps the width. */}
          <Button
            aria-label="Open the listing"
            onClick={() => openUrlInJobFinderBrowser(job.url)}
            size="toolbar"
            title="Open the listing"
            variant="ghost"
          >
            <ExternalLink aria-hidden />
            <span className="hidden @2xl/resume:inline">Listing</span>
          </Button>
          <Button
            aria-label="Move back to Find jobs"
            onClick={props.onMoveBack}
            size="toolbar"
            title="Move back to Find jobs"
            variant="ghost"
          >
            <ArrowLeftToLine aria-hidden />
            <span className="hidden @2xl/resume:inline">Move back</span>
          </Button>
        </div>
      </header>

      {/* Two rows at most at 1280×720: the level, its status and the view
          first; the letter, the files and the actions after them. When the
          actions fit beside the view (a job still waiting to be written has
          only the letter) they share its line instead of taking one of
          their own; otherwise they wrap whole to a second, right-aligned
          row. One row that wrapped where it liked took three and cost the
          paper a fifth of the pane. */}
      <div
        className={
          reviewing
            ? "hidden"
            : "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 [&_[data-slot=button].h-8]:h-7 [&_[data-slot=segmented-control].h-8]:h-7"
        }
        data-resume-toolbar
      >
        <div
          className="flex min-w-0 grow flex-wrap items-center gap-2"
          data-resume-toolbar-row="view"
        >
          <SegmentedControl<ResumeLevel | "">
            className="max-w-full"
            label="Resume level"
            onValueChange={(next) => next && void changeLevel(next)}
            options={LEVELS.map((value) => ({
              value,
              label: LEVEL_LABEL[value],
              title: LEVEL_HINT[value],
              disabled: busy,
            }))}
            value={level ?? ""}
          />
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          {/* A failed save is not a passing state: its reason and its two
              ways out stay in this row until the person picks one. */}
          {view.saveStatus === "failed" ? (
            <span className="text-xs text-foreground-muted">
              {view.saveError}
            </span>
          ) : null}
          {view.saveStatus === "failed" && (
            <div className="flex gap-2">
              <Button
                size="toolbar"
                variant="outline"
                onClick={() => void view.saveMyEdits()}
              >
                Save my edits
              </Button>
              <Button size="toolbar" variant="ghost" onClick={view.loadSaved}>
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
                  value={mode}
                />
              </div>
            ) : draft ? (
              <SegmentedControl<ResumeViewMode | "changes" | "letter">
                className="max-w-full"
                label="Read or edit the resume"
                onValueChange={(next) => {
                  if (next !== "letter") chooseView(next);
                }}
                options={[
                  ...RESUME_VIEW_MODE_OPTIONS,
                  {
                    value: "changes",
                    label: diffSummary.totalChanges
                      ? `Changes (${diffSummary.totalChanges})`
                      : "Changes",
                    title: "Review changes from your base profile",
                  },
                ]}
                // With the letter open no view is pressed, so each one is a
                // way back to the resume.
                value={showLetter ? "letter" : showChanges ? "changes" : mode}
              />
            ) : null}
          </div>
        </div>
        <div
          className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-2"
          data-resume-toolbar-row="actions"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">
            {letterReady ? (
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
              <>
                <Button
                  disabled={busy || exportingFormat === "docx"}
                  onClick={() => void download("pdf")}
                  pending={exportingFormat === "pdf"}
                  size="toolbar"
                  title="Export PDF"
                  variant="outline"
                >
                  <Download aria-hidden />
                  PDF
                </Button>
                <Button
                  aria-label="Export Word (.docx)"
                  disabled={busy || exportingFormat === "pdf"}
                  onClick={() => void download("docx")}
                  pending={exportingFormat === "docx"}
                  size="toolbar"
                  title="Export Word (.docx)"
                  variant="outline"
                >
                  <FileText aria-hidden />
                  Word (.docx)
                </Button>
              </>
            ) : level === "original" && pendingLevel === null ? (
              // Original sends the imported file itself, so the file action
              // opens that file instead of drawing a PDF of it.
              <Button
                disabled={!originalFile.file}
                onClick={() => void originalFile.open()}
                size="toolbar"
                title={originalFile.file?.fileName}
                variant="outline"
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
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden">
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
                  disabled={props.applying}
                  onClick={props.onApply}
                  pending={props.applying}
                  size="toolbar"
                >
                  <RotateCcw aria-hidden />
                  Try again
                </Button>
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
              </>
            ) : props.application?.status === "ready" ? (
              <Button
                onClick={() => {
                  const id = props.application?.id;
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
            ) : props.application?.status === "needs_you" ? (
              <OpenApplicationNeed
                applicationId={props.application.id}
                jobId={job.id}
                label="Answer in Needs you"
              />
            ) : props.application && !failedApply ? (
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
                Apply
              </Button>
            ) : writing && !props.approving ? null : (
              // While the page is still being written there is nothing to
              // approve or send: the status beside the level says so, and the
              // buttons arrive with the page. A written resume can be applied
              // with as it is; approving it stays the person's own marker.
              <>
                {canApprove && !needsAggressiveApproval ? (
                  <Button
                    disabled={
                      props.applying ||
                      props.approving ||
                      props.approvingAndApplying
                    }
                    onClick={props.onApply}
                    pending={props.applying}
                    size="toolbar"
                    title="Apply to this job with the current resume"
                    variant={props.bulkActive ? "outline" : "primary"}
                  >
                    Apply
                  </Button>
                ) : null}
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
                    canApprove
                      ? needsAggressiveApproval
                        ? "Confirm this exact Aggressive draft after reviewing its proposed assumptions"
                        : "Approve this resume and move it to Approved"
                      : "You can approve it once the page is written"
                  }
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
                    title={
                      canApprove
                        ? `${modShortcut("Enter")} approves, queues Apply, and opens the next`
                        : "You can approve and apply once the page is written"
                    }
                    variant={
                      needsAggressiveApproval && !props.bulkActive
                        ? "primary"
                        : "outline"
                    }
                  >
                    Approve &amp; apply
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>

      {/* The job's notes, sharing one compact strip above the paper so even
          simultaneous eligibility, stop-reason, Aggressive, employer Needs
          you and out-of-date notices never crush the resume below 55%
          viewport height at 1280x720. Each is one line; its full sentence is
          in the tooltip and its action and dismiss stay on the line. */}
      <CompactNoteStrip key={`notes:${job.id}`}>
        {effectiveEligibilityNote ? (
          <CompactNote
            dataAttributes={{ "data-shortlist-eligibility": "" }}
            key={`eligibility:${job.id}`}
            label="Work eligibility"
            subject="the work eligibility note"
            text={effectiveEligibilityNote}
          />
        ) : null}
        {waitingForAi ? (
          <CompactNote
            key={`ai:${job.id}`}
            label="Apply paused"
            role="status"
            subject="why Apply is waiting"
            text={`${waitingForAi.cause} ${waitingForAi.recovery}`}
          />
        ) : failedApply || effectiveApplication === null ? (
          <ApplicationStopReason
            key={`${job.id}:${failedApply?.id ?? ""}:${failedApply?.triedAt ?? ""}`}
            jobId={job.id}
            failure={failedApply}
          />
        ) : null}
        {needsAggressiveApproval &&
        ready &&
        draft &&
        !writing &&
        !reviewing &&
        (!effectiveApplication || waitingForApproval || failedApply) &&
        !notices.isDismissed(aggressiveNoticeKey) ? (
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 bg-(--warning-surface) px-2.5 py-0.5 text-xs leading-5 text-(--warning-text)"
            data-aggressive-approval-banner
            data-aggressive-approval-compact={showChanges ? "true" : undefined}
            key={`aggressive:${job.id}`}
            role="status"
          >
            <span
              className="min-w-0 flex-1 truncate"
              title={`Review this Aggressive draft before applying. ${
                showChanges
                  ? "Approval covers only this version; edits and rewrites clear it."
                  : "Check the assumptions and edit or remove anything inaccurate. Approval covers only this version. Edits and rewrites clear it."
              }${
                waitingForApproval
                  ? effectiveApplication?.status === "needs_you"
                    ? " Your application will keep its place in Needs you."
                    : " Apply will continue with this file once you approve it."
                  : ""
              }`}
            >
              <strong>Review this Aggressive draft before applying.</strong>{" "}
              {showChanges
                ? "Approval covers only this version; edits and rewrites clear it."
                : "Check the assumptions and edit or remove anything inaccurate. Approval covers only this version. Edits and rewrites clear it."}
              {waitingForApproval
                ? effectiveApplication?.status === "needs_you"
                  ? " Your application will keep its place in Needs you."
                  : " Apply will continue with this file once you approve it."
                : null}
            </span>
            {!showChanges ? (
              <Button
                className="h-5 px-1.5 text-xs"
                onClick={() => chooseView("changes")}
                size="xs"
                variant="outline"
              >
                Show assumptions
              </Button>
            ) : null}
            <ResumeNoticeDismissButton
              label="Aggressive review notice"
              onDismiss={() => notices.dismiss(aggressiveNoticeKey)}
            />
          </div>
        ) : null}
        {employerNeedsYou && !notices.isDismissed(employerNoticeKey) ? (
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 bg-(--warning-surface) px-2.5 py-0.5 text-xs leading-5 text-(--warning-text)"
            data-employer-needs-you-callout={employerNeedsYou.employerKey}
            key={`employer:${job.id}`}
            role="status"
          >
            <span className="min-w-0 flex-1 truncate" title={employerText}>
              <strong>{employerNeedsYou.company}</strong>
              {employerText.slice(employerNeedsYou.company.length)}
            </span>
            <Button
              className="h-5 px-1.5 text-xs"
              onClick={() =>
                void navigate(
                  `/job-finder/actions?employer=${encodeURIComponent(employerNeedsYou.company)}`,
                )
              }
              size="xs"
              variant="outline"
            >
              Open in Needs you
            </Button>
            <ResumeNoticeDismissButton
              label="this employer’s Needs you notice"
              onDismiss={() => notices.dismiss(employerNoticeKey!)}
            />
          </div>
        ) : null}
        {staleQueued && !notices.isDismissed(staleNoticeKey) ? (
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 bg-(--warning-surface) px-2.5 py-0.5 text-xs leading-5 text-(--warning-text)"
            data-resume-stale-banner
            key={`stale:${job.id}`}
            role="status"
          >
            <span className="min-w-0 flex-1 truncate" title={staleText}>
              {staleText}
            </span>
            {writeRequested !== job.id ? (
              <Button
                className="h-5 px-1.5 text-xs"
                disabled={busy || props.applying}
                onClick={() => void requestResume()}
                size="xs"
                variant="outline"
              >
                Write fresh resume
              </Button>
            ) : null}
            <ResumeNoticeDismissButton
              label="out-of-date resume notice"
              onDismiss={() => notices.dismiss(staleNoticeKey)}
            />
          </div>
        ) : null}
      </CompactNoteStrip>

      {view.loadError && !notices.isDismissed(loadErrorKey) ? (
        <div className="flex min-w-0 items-start gap-2" data-resume-load-error>
          <div className="min-w-0 flex-1">
            <ListReadError
              error={view.loadError}
              inline
              inlineText="Couldn’t read the latest version of this resume. What you see, and any typing, is kept."
              onRetry={() => void view.refresh()}
              what="This resume"
            />
          </div>
          <ResumeNoticeDismissButton
            label="resume read warning"
            onDismiss={() => notices.dismiss(loadErrorKey!)}
          />
        </div>
      ) : null}

      {!notices.isDismissed(failureNoticeKey) ? (
        <ResumeFailureNotice
          applyHasTakenOver={Boolean(applyHasTakenOver)}
          {...(failureNoticeKey
            ? { onDismiss: () => notices.dismiss(failureNoticeKey) }
            : {})}
          busy={busy || props.applying}
          canApply={canApply}
          hasApplication={Boolean(props.application)}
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
              <ResumeEditor
                className={cn(
                  !explicitMode && !reviewing && "@min-[88rem]/resume:flex",
                  mode === "read" && "hidden",
                )}
                disabled={busy || !ready}
                draft={draft}
                focusRequest={editorRequest}
                key={reviewKey}
                onActiveTargetChange={(targetId) =>
                  setActiveTarget({ reviewKey, targetId })
                }
                onChange={view.edit}
                templates={view.templates}
              />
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
                    error={view.previewError}
                    label={`${resumeName} for ${job.title}`}
                    onRetry={view.redraw}
                    onSelectTarget={
                      ready && !busy ? editFromPreview : undefined
                    }
                    preview={view.preview}
                    selectedTargetId={selectedTargetId}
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
                          <StatusBadge tone={status.tone}>
                            {status.label}
                          </StatusBadge>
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
                            (!props.application ||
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
                                    needsAggressiveApproval && !props.bulkActive
                                      ? "primary"
                                      : "outline"
                                  }
                                >
                                  Approve &amp; apply
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                        </>
                      ) : null
                    }
                    disabled={busy || !ready}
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
        ) : onDemand && (!props.application || waitingForApproval) ? (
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
