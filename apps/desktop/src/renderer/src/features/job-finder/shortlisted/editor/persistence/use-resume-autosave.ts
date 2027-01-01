import type { ResumeEditorState } from "../../resume/loading/use-resume-view-state";
import type { ResumeChangeResult } from "@nestor/contracts";
import type { ResumeDraft, StoredResume } from "@nestor/contracts";
import { useCallback, useEffect } from "react";
import {
  writeResumeCache,
  invalidateResumeCache,
} from "../../resume/loading/resume-view-cache";
import { describeError } from "../../resume/notices/resume-command-error";
import { SAVE_DELAY_MS } from "../../resume/loading/resume-view-state";

interface ResumeAutosaveInput {
  document: ResumeEditorState["document"];
  documentActions: ResumeEditorState["documentActions"];
  saveState: ResumeEditorState["saveState"];
  saveActions: ResumeEditorState["saveActions"];
  reads: ResumeEditorState["reads"];
  edits: ResumeEditorState["edits"];
  persist: (
    id: number,
    saved: StoredResume,
    current: ResumeDraft,
  ) => Promise<ResumeChangeResult>;
  jobId: number | null;
  saveLeftJob: (id: number) => Promise<boolean>;
  syncCloseProtection: () => void;
}

export function useResumeAutosave({
  document,
  documentActions,
  saveState,
  saveActions,
  reads,
  edits,
  persist,
  jobId,
  saveLeftJob,
  syncCloseProtection,
}: ResumeAutosaveInput) {
  const { job, draft } = document;
  const { setResume } = documentActions;
  const { dirty, saveStatus } = saveState;
  const { setSaveStatus, setDirty, setSaveError } = saveActions;
  const { latest, displayed, dirtyWhileHidden, mounted } = reads;
  const { conflicted, saving, unsaved, saveForClose } = edits;

  const save = useCallback(async () => {
    if (conflicted.current) return false;
    const { jobId: id, resume: saved, draft: current } = latest.current;
    if (id === null || !saved || !current) return false;
    const pending = saving.current.get(id);
    if (pending) return pending;
    setSaveStatus("saving");
    const work = async () => {
      try {
        const next = await persist(id, saved, current);
        if (latest.current.jobId !== id) return false;
        setResume(next);
        // Edits made while saving are saved by the next round.
        const finished = latest.current.draft === current;
        latest.current = { ...latest.current, resume: next, dirty: !finished };
        if (finished) {
          setDirty(false);
          const currentJob = displayed.current.job;
          const currentDrawing = displayed.current.drawing;
          if (
            !unsaved.current.has(id) &&
            !dirtyWhileHidden.current &&
            currentJob !== null &&
            currentJob.id === id &&
            next.draft !== null &&
            currentDrawing !== null &&
            currentDrawing.jobId === id &&
            currentDrawing.draft === current &&
            currentDrawing.page !== null
          ) {
            writeResumeCache(id, {
              job: currentJob,
              resume: next,
              templates: displayed.current.templates,
              draft: next.draft,
              page: currentDrawing.page,
              stopReason: displayed.current.stopReason,
            });
          } else {
            invalidateResumeCache([id]);
          }
        } else {
          invalidateResumeCache([id]);
        }
        setSaveStatus("saved");
        setSaveError(null);
        return finished;
      } catch (error) {
        if (latest.current.jobId !== id) return false;
        setSaveStatus("failed");
        setSaveError(describeError(error));
        conflicted.current = true;
        return false;
      }
    };
    const pendingSave = work();
    saving.current.set(id, pendingSave);
    try {
      return await pendingSave;
    } finally {
      saving.current.delete(id);
    }
  }, [persist]);

  useEffect(() => {
    if (!dirty || saveStatus !== "saved" || job?.id !== jobId) return;
    const timer = setTimeout(() => void save(), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [dirty, draft, job?.id, jobId, save, saveStatus]);

  // Closing the window saves the shown job's edit (even before the
  // autosave above fires) and every job left behind; only typing that
  // still is not saved afterwards makes the close ask.
  saveForClose.current = async () => {
    const shownDirty = () => mounted.current && latest.current.dirty;
    const shown = latest.current.jobId;
    // A second round saves typing that landed while a save was running.
    for (
      let round = 0;
      round < 2 && shownDirty() && !conflicted.current;
      round++
    )
      await save();
    for (const id of [...unsaved.current.keys()])
      if (!(id === shown && shownDirty())) await saveLeftJob(id);
    syncCloseProtection();
    return unsaved.current.size === 0 && !shownDirty();
  };
  useEffect(() => {
    syncCloseProtection();
  }, [dirty, syncCloseProtection]);

  return { save };
}
