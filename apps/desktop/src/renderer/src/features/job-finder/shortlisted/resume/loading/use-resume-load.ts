import type { ResumeEditorState } from "./use-resume-view-state";
import type { ResumeCommandOutputs, ResumeDraft } from "@nestor/contracts";
import { useCallback } from "react";
import { renderPreview, reuseDrawing } from "./resume-preview-drawing";
import { loadStopReason } from "../../job/resume-stop-reason";
import { writeResumeCache } from "./resume-view-cache";
import {
  refreshResumeMetadata,
  showCleanResume,
  showResumeReadError,
  showRetainedResume,
  type ResumeReadState,
} from "./resume-load-commit";

type ResumeRead = ResumeCommandOutputs["get_resume"];

interface ResumeReadRequest {
  id: number;
  stillMounted: () => boolean;
  canCommit: () => boolean;
  stopReason: ReturnType<typeof loadStopReason>;
  view: ResumeRead;
  switching: boolean;
}

function storeReadPreview(
  id: number,
  view: ResumeRead,
  snapshot: {
    draft: ResumeDraft | null;
    page: Parameters<typeof writeResumeCache>[1]["page"];
    stopReason: Awaited<ReturnType<typeof loadStopReason>>;
  },
) {
  writeResumeCache(id, {
    job: view.job,
    resume: view.resume,
    templates: view.templates,
    ...snapshot,
  });
}

function preservesEditorDraft(
  { reads: { latest }, edits: { history } }: ResumeReadState,
  view: ResumeRead,
  draft: ResumeDraft,
) {
  // A store notification may echo a save or confirm a cached read. Keep the
  // editor's exact text and history if its draft or saved revision matches.
  return (
    JSON.stringify(latest.current.draft) === JSON.stringify(draft) ||
    ((history.current.past.length > 0 || history.current.future.length > 0) &&
      view.resume?.updatedAt === latest.current.resume?.updatedAt &&
      JSON.stringify(latest.current.resume?.draft) === JSON.stringify(draft))
  );
}

function isOlderRead(state: ResumeReadState, view: ResumeRead) {
  const saved = state.reads.latest.current.resume;
  return saved && view.resume && view.resume.updatedAt < saved.updatedAt;
}

async function loadSelectedResume(
  state: ResumeReadState,
  request: ResumeReadRequest,
) {
  const {
    id,
    stillMounted,
    canCommit,
    stopReason: stopReasonPromise,
    view,
    switching,
  } = request;
  const {
    reads: { latest, displayed },
    edits: { unsaved },
  } = state;
  const retained = unsaved.current.get(id);
  if (!latest.current.dirty && retained) {
    const [drawing, stopReason] = await Promise.all([
      reuseDrawing(displayed.current.drawing, id, switching, retained.draft) ??
        renderPreview(id, retained.draft),
      stopReasonPromise,
    ]);
    if (!canCommit() || unsaved.current.get(id) !== retained) return;
    showRetainedResume(
      state,
      { jobId: id, view, draft: retained.draft, drawing, stopReason },
      retained,
    );
    return;
  }

  if (latest.current.dirty) {
    const stopReason = await stopReasonPromise;
    if (stillMounted())
      refreshResumeMetadata(state, { view, stopReason }, true);
    return;
  }

  await loadCleanResume(state, request);
}

async function loadCleanResume(
  state: ResumeReadState,
  {
    id,
    canCommit,
    stopReason: stopReasonPromise,
    view,
    switching,
  }: ResumeReadRequest,
) {
  const {
    reads: { latest, displayed, dirtyWhileHidden },
    edits: { unsaved },
  } = state;
  const draft = view.resume?.draft ?? null;
  const currentDrawing = displayed.current.drawing;
  if (
    !switching &&
    latest.current.draft &&
    draft &&
    preservesEditorDraft(state, view, draft)
  ) {
    const stopReason = await stopReasonPromise;
    if (!canCommit()) return;
    refreshResumeMetadata(state, { view, stopReason }, false);
    if (
      !unsaved.current.has(id) &&
      !dirtyWhileHidden.current &&
      currentDrawing?.jobId === id &&
      currentDrawing.page !== null
    ) {
      storeReadPreview(id, view, {
        draft,
        page: currentDrawing.page,
        stopReason,
      });
    }
    return;
  }

  await renderCleanResume(
    state,
    { id, canCommit, stopReason: stopReasonPromise, view, switching },
    draft,
    currentDrawing,
  );
}

async function renderCleanResume(
  state: ResumeReadState,
  {
    id,
    canCommit,
    stopReason: stopReasonPromise,
    view,
    switching,
  }: Omit<ResumeReadRequest, "stillMounted">,
  draft: ResumeDraft | null,
  currentDrawing: ResumeEditorState["document"]["drawing"],
) {
  const {
    reads: { latest, displayed, dirtyWhileHidden },
    edits: { unsaved },
  } = state;
  const [drawing, stopReason] = await Promise.all([
    draft === null
      ? null
      : (reuseDrawing(currentDrawing, id, switching, draft) ??
        renderPreview(id, draft)),
    stopReasonPromise,
  ]);
  if (!canCommit()) return;
  if (latest.current.dirty || unsaved.current.has(id)) {
    if (displayed.current.job?.id === id)
      refreshResumeMetadata(state, { view, stopReason }, true);
    return;
  }
  if (isOlderRead(state, view)) return;

  showCleanResume(state, { jobId: id, view, draft, drawing, stopReason });
  if (
    !dirtyWhileHidden.current &&
    (draft === null || (drawing !== null && drawing.page !== null))
  ) {
    storeReadPreview(id, view, {
      draft,
      page: drawing?.page ?? null,
      stopReason,
    });
  }
}

export function useResumeLoad(state: ResumeReadState) {
  const {
    reads: { loadSequence, latest, displayed, mounted },
    edits: { saving },
    documentActions,
  } = state;
  const load = useCallback(async (id: number) => {
    const sequence = ++loadSequence.current;
    const stopReason = loadStopReason(id);
    const isLatest = () =>
      sequence === loadSequence.current && latest.current.jobId === id;
    const stillMounted = () => mounted.current && isLatest();
    const canCommit = () => stillMounted() && !saving.current.has(id);
    let view: ResumeRead;
    try {
      view = await window.nestor.resumes.run("get_resume", { jobId: id });
    } catch (error) {
      if (isLatest()) showResumeReadError(state, id, error);
      return;
    }
    if (!isLatest()) return;
    if (saving.current.has(id) || isOlderRead(state, view)) {
      documentActions.setLoadError(null);
      return;
    }
    await loadSelectedResume(state, {
      id,
      stillMounted,
      canCommit,
      stopReason,
      view,
      switching: displayed.current.job?.id !== id,
    });
  }, []);
  return { load };
}
