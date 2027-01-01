import type { useResume } from "../use-resume";
import type { ResumePaneProps } from "../resume-pane-model";
import type { ResumeViewMode, ResumeLevel } from "@nestor/contracts";
import {
  type EmployerNeedsYouSummary,
  type ResumeDraft,
  type ShortlistedApplication,
  type StoredResume,
} from "@nestor/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { coverLetterAvailable } from "../../cover-letter/cover-letter-bridge";
import type { PaneSnapshot } from "../resume-pane-model";

/**
 * Returns the draft to display for the currently selected level.
 * Preserves existing drafts when `state === "queued"` (stale after profile
 * update) or `state === "failed"` (interrupted posting verification / refresh)
 * while excluding cross-level Undo remnants during an active level switch.
 */
export function resolveVisibleDraft(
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

interface ResumePaneSnapshotInput {
  view: ReturnType<typeof useResume>;
  props: ResumePaneProps;
  letterOpen: boolean;
  mode: ResumeViewMode;
  pendingLevel: ResumeLevel | null;
  regeneratingJobId: number | null;
}

export function useResumePaneSnapshot({
  view,
  props,
  letterOpen,
  mode,
  pendingLevel,
  regeneratingJobId,
}: ResumePaneSnapshotInput) {
  const incoming = useIncomingResumeSnapshot(view, props);

  // Hold the previous committed job snapshot while the incoming job's hidden
  // preview iframe finishes loading (`onLoad`), then promote both the iframe
  // and the entire pane snapshot in one single atomic commit (zero header vs
  // tier pill vs iframe desync).
  const [committed, setCommitted] = useState<PaneSnapshot | null>(incoming);
  const latestIncomingRef = useRef<PaneSnapshot | null>(incoming);
  latestIncomingRef.current = incoming;

  const letterReady = coverLetterAvailable();
  const showLetter = letterReady && letterOpen;
  const shouldStage = canStagePreview(committed, incoming, {
    showLetter,
    mode,
    pendingLevel,
    regeneratingJobId,
  });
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

  return { displayed, stagedHtml, promoteStaged, letterReady, showLetter };
}

function useIncomingResumeSnapshot(
  view: ResumePaneSnapshotInput["view"],
  props: ResumePaneSnapshotInput["props"],
) {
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
    view.job &&
    view.switching &&
    lastRowPropsRef.current?.jobId === view.job.id,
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

  return incoming;
}

function canStagePreview(
  committed: PaneSnapshot | null,
  incoming: PaneSnapshot | null,
  {
    showLetter,
    mode,
    pendingLevel,
    regeneratingJobId,
  }: Omit<ResumePaneSnapshotInput, "props" | "view" | "letterOpen"> & {
    showLetter: boolean;
  },
) {
  if (!committed || !incoming || committed.job.id === incoming.job.id)
    return false;
  return (
    previewCanStay(committed, {
      showLetter,
      mode,
      pendingLevel,
      regeneratingJobId,
    }) &&
    incoming.preview?.html !== committed.preview?.html &&
    incoming.resume?.state !== "writing" &&
    Boolean(
      incoming.preview?.html &&
      resolveVisibleDraft(incoming.resume, incoming.rawDraft, incoming.dirty),
    )
  );
}

function previewCanStay(
  committed: PaneSnapshot,
  {
    showLetter,
    mode,
    pendingLevel,
    regeneratingJobId,
  }: Omit<ResumePaneSnapshotInput, "props" | "view" | "letterOpen"> & {
    showLetter: boolean;
  },
) {
  return (
    !showLetter &&
    mode !== "edit" &&
    pendingLevel === null &&
    regeneratingJobId !== committed.job.id &&
    committed.resume?.state !== "writing" &&
    Boolean(
      committed.preview?.html &&
      resolveVisibleDraft(
        committed.resume,
        committed.rawDraft,
        committed.dirty,
      ),
    )
  );
}
