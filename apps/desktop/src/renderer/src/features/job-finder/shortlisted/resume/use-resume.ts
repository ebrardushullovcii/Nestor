import { useResumeViewState } from "./loading/use-resume-view-state";
import { useResumePersistence } from "../editor/persistence/use-resume-persistence";
import { useResumeLoad } from "./loading/use-resume-load";
import { useResumeBackgroundSave } from "../editor/persistence/use-resume-background-save";
import { useResumeJobLifecycle } from "./loading/use-resume-job-lifecycle";
import { useResumeAutosave } from "../editor/persistence/use-resume-autosave";
import { useResumePreviewDrawing } from "./loading/use-resume-preview-drawing";
import { useResumeEditHistory } from "../editor/persistence/use-resume-edit-history";
import { useResumeFlush } from "../editor/persistence/use-resume-flush";

/**
 * One shortlisted job's resume in the editor: the saved resume, the draft as
 * the person is editing it, autosave, and a live preview of every edit.
 */
export function useResume(jobId: number | null) {
  const editor = useResumeViewState({ jobId });
  const { syncCloseProtection, persist } = useResumePersistence({
    reads: editor.reads,
    edits: editor.edits,
  });
  const { load } = useResumeLoad({
    documentActions: editor.documentActions,
    saveActions: editor.saveActions,
    reads: editor.reads,
    edits: editor.edits,
  });
  const { saveLeftJob, saveInBackground } = useResumeBackgroundSave({
    documentActions: editor.documentActions,
    reads: editor.reads,
    edits: editor.edits,
    persist,
    load,
    syncCloseProtection,
  });
  const { refresh } = useResumeJobLifecycle({
    documentActions: editor.documentActions,
    saveActions: editor.saveActions,
    reads: editor.reads,
    edits: editor.edits,
    saveInBackground,
    jobId,
    syncCloseProtection,
    load,
  });

  const { save } = useResumeAutosave({
    document: editor.document,
    documentActions: editor.documentActions,
    saveState: editor.saveState,
    saveActions: editor.saveActions,
    reads: editor.reads,
    edits: editor.edits,
    persist,
    jobId,
    saveLeftJob,
    syncCloseProtection,
  });

  useResumePreviewDrawing({
    document: editor.document,
    documentActions: editor.documentActions,
    reads: editor.reads,
    edits: editor.edits,
    jobId,
  });

  const { edit, stepHistory } = useResumeEditHistory({
    documentActions: editor.documentActions,
    saveActions: editor.saveActions,
    reads: editor.reads,
    edits: editor.edits,
    syncCloseProtection,
  });
  const { flush, saveMyEdits, loadSaved, latestUpdatedAt } = useResumeFlush({
    saveActions: editor.saveActions,
    reads: editor.reads,
    edits: editor.edits,
    save,
    saveLeftJob,
    syncCloseProtection,
    refresh,
  });
  const { job, resume, templates, draft, drawing, stopReason, loadError } =
    editor.document;
  const { dirty, saveStatus, saveError } = editor.saveState;
  const { displayed } = editor.reads;
  const { history } = editor.edits;
  const { setDrawing, retryPreview } = editor.documentActions;
  const displayedJobId = job?.id ?? null;

  return {
    job,
    resume,
    templates,
    draft,
    dirty,
    saveStatus,
    saveError,
    switching:
      jobId !== null && displayedJobId !== null && displayedJobId !== jobId,
    // Local edits leave the last successful paper mounted until the new
    // drawing arrives. Uncached job switches also keep the displayed job's
    // paper mounted until the new job and its preview commit together.
    preview:
      displayedJobId !== null && drawing?.jobId === displayedJobId && draft
        ? drawing.page
        : null,
    previewError:
      displayedJobId !== null &&
      drawing?.jobId === displayedJobId &&
      drawing.draft === draft
        ? drawing.error
        : null,
    redraw: () => {
      displayed.current = { ...displayed.current, drawing: null };
      setDrawing(null);
      retryPreview((n) => n + 1);
    },
    loadError,
    stopReason: displayedJobId !== null ? stopReason : null,
    edit,
    undo: history.current.past.length ? () => stepHistory("past") : null,
    redo: history.current.future.length ? () => stepHistory("future") : null,
    flush,
    latestUpdatedAt,
    saveMyEdits,
    loadSaved,
    refresh,
  };
}
