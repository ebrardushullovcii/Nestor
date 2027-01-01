import type { JobDetail, ResumeDraft, StoredResume } from "@nestor/contracts";
import { useRef, useState } from "react";
import type { StopReason } from "../../job/application-stop-reason";
import type {
  ResumeTemplates,
  SaveStatus,
  DrawingState,
  CurrentResumeView,
  DisplayedResumeView,
} from "./resume-view-state";
import { emptyHistory } from "../../editor/persistence/resume-edit-history";

export function useResumeViewState({ jobId }: { jobId: number | null }) {
  const [job, setJob] = useState<JobDetail | null>(null);
  const [resume, setResume] = useState<StoredResume | null>(null);
  const [templates, setTemplates] = useState<ResumeTemplates>([]);
  const [draft, setDraft] = useState<ResumeDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<DrawingState | null>(null);
  const [stopReason, setStopReason] = useState<StopReason | null>(null);
  const [previewRequest, retryPreview] = useState(0);
  // The last read of this job's resume failed: with nothing shown yet the
  // pane says so in place of the page; over a page already shown it is one
  // line, and the page (and any typing) stays.
  const [loadError, setLoadError] = useState<string | null>(null);
  const stateMatchesJob = jobId !== null && job?.id === jobId;
  const latest = useRef<CurrentResumeView>({
    jobId,
    resume: stateMatchesJob ? resume : null,
    draft: stateMatchesJob ? draft : null,
    dirty: stateMatchesJob ? dirty : false,
  });
  const displayed = useRef<DisplayedResumeView>({
    job,
    templates,
    drawing,
    stopReason,
  });
  const history = useRef(emptyHistory());
  const saving = useRef(new Map<number, Promise<boolean>>());
  const loadSequence = useRef(0);
  const conflicted = useRef(false);
  const dirtyWhileHidden = useRef(false);
  const onShownChange = useRef<(() => void) | null>(null);
  const unsaved = useRef(
    new Map<number, { resume: StoredResume; draft: ResumeDraft }>(),
  );
  latest.current = {
    jobId,
    resume: stateMatchesJob ? resume : null,
    draft: stateMatchesJob ? draft : null,
    dirty: stateMatchesJob ? dirty : false,
  };
  displayed.current = { job, templates, drawing, stopReason };
  const shownJob = useRef<number | null>(null);
  const mounted = useRef(true);
  /**
   * Jobs left behind with a conflict the person has not settled: their
   * typing is kept, never written over the newer saved resume, and a close
   * asks about it.
   */
  const conflictedJobs = useRef(new Set<number>());

  // Closing the window is protected while any job still holds typing that
  // is not saved: the one shown, or one left behind (saving, failed, or in
  // conflict). The close saves what it can first and asks about the rest.
  const closeKey = useRef(Symbol("resume-edits")).current;
  const saveForClose = useRef<() => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  // Once the editor is gone (Job Finder itself unmounted) it registers
  // nothing: left-behind saves still run, but a dead editor never holds a
  // close.

  return {
    document: {
      job,
      resume,
      templates,
      draft,
      drawing,
      stopReason,
      loadError,
      previewRequest,
    },
    documentActions: {
      setJob,
      setResume,
      setTemplates,
      setDraft,
      setDrawing,
      setStopReason,
      setLoadError,
      retryPreview,
    },
    saveState: { dirty, saveStatus, saveError },
    saveActions: { setDirty, setSaveStatus, setSaveError },
    reads: {
      latest,
      displayed,
      loadSequence,
      dirtyWhileHidden,
      onShownChange,
      shownJob,
      mounted,
    },
    edits: {
      history,
      saving,
      conflicted,
      unsaved,
      conflictedJobs,
      closeKey,
      saveForClose,
    },
  };
}

export type ResumeEditorState = ReturnType<typeof useResumeViewState>;
