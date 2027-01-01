import {
  useResumeViewState,
  type ResumeEditorState,
} from "./loading/use-resume-view-state";

import { useResumeLoad } from "./loading/use-resume-load";
import { useResumeBackgroundSave } from "../editor/persistence/use-resume-background-save";
import { useResumeJobLifecycle } from "./loading/use-resume-job-lifecycle";
import { useResumeAutosave } from "../editor/persistence/use-resume-autosave";
import { useResumePreviewDrawing } from "./loading/use-resume-preview-drawing";
import { useResumeEditHistory } from "../editor/persistence/use-resume-edit-history";
import { useResumeFlush } from "../editor/persistence/use-resume-flush";
import type { ResumeDraft, StoredResume } from "@nestor/contracts";
import { useCallback } from "react";
import { setPendingCloseSave } from "@renderer/pages/job-finder-window-close-guard";
import { invalidateResumeCache } from "./loading/resume-view-cache";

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

interface ResumePersistenceInput {
  reads: ResumeEditorState["reads"];
  edits: ResumeEditorState["edits"];
}

function useResumePersistence({ reads, edits }: ResumePersistenceInput) {
  const { mounted, latest } = reads;
  const { unsaved, closeKey, saveForClose, conflictedJobs } = edits;

  const syncCloseProtection = useCallback(() => {
    const unsavedTyping =
      mounted.current && (unsaved.current.size > 0 || latest.current.dirty);
    setPendingCloseSave(
      closeKey,
      unsavedTyping ? () => saveForClose.current() : null,
    );
  }, [closeKey]);

  /** Writes one job's draft; keeps the unsaved copy current either way. */
  const persist = useCallback(
    async (id: number, saved: StoredResume, current: ResumeDraft) => {
      const next = await window.nestor.resumes.run("save_resume", {
        jobId: id,
        draft: current,
        expectedUpdatedAt: saved.updatedAt,
        allowRemoval: true,
      });
      const retained = unsaved.current.get(id);
      if (retained?.draft === current) unsaved.current.delete(id);
      else if (retained) unsaved.current.set(id, { ...retained, resume: next });
      conflictedJobs.current.delete(id);
      invalidateResumeCache([id]);
      syncCloseProtection();
      return next;
    },
    [syncCloseProtection],
  );

  return { syncCloseProtection, persist };
}
