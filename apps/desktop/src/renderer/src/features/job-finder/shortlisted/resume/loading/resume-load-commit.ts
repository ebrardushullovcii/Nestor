import type {
  ResumeCommandOutputs,
  ResumeDraft,
  StoredResume,
} from "@nestor/contracts";
import type { StopReason } from "../../job/application-stop-reason";
import { describeError } from "../notices/resume-command-error";
import { emptyHistory } from "../../editor/persistence/resume-edit-history";
import { sameStopReason } from "../../job/resume-stop-reason";
import { CONFLICT_ERROR, type DrawingState } from "./resume-view-state";
import type { ResumeEditorState } from "./use-resume-view-state";

export type ResumeReadState = Pick<
  ResumeEditorState,
  "documentActions" | "saveActions" | "reads" | "edits"
>;
type ResumeRead = ResumeCommandOutputs["get_resume"];

export function showResumeReadError(
  state: ResumeReadState,
  jobId: number,
  error: unknown,
) {
  const {
    reads: { latest, displayed },
    edits: { history, conflicted },
    documentActions,
    saveActions,
  } = state;
  if (displayed.current.job?.id !== jobId) {
    history.current = emptyHistory();
    conflicted.current = false;
    latest.current = { jobId, resume: null, draft: null, dirty: false };
    displayed.current = {
      job: null,
      templates: [],
      drawing: null,
      stopReason: null,
    };
    documentActions.setJob(null);
    documentActions.setTemplates([]);
    documentActions.setResume(null);
    documentActions.setDraft(null);
    saveActions.setDirty(false);
    documentActions.setDrawing(null);
    documentActions.setStopReason(null);
    saveActions.setSaveError(null);
    saveActions.setSaveStatus("saved");
  }
  documentActions.setLoadError(describeError(error));
}

interface ResumeReadMetadata {
  view: ResumeRead;
  stopReason: StopReason | null;
}

function updateStopReason(
  setStopReason: ResumeEditorState["documentActions"]["setStopReason"],
  stopReason: StopReason | null,
) {
  setStopReason((current) =>
    sameStopReason(current, stopReason) ? current : stopReason,
  );
}

export function refreshResumeMetadata(
  {
    reads: { latest, displayed },
    edits: { conflicted },
    documentActions,
    saveActions,
  }: ResumeReadState,
  { view, stopReason }: ResumeReadMetadata,
  dirty: boolean,
) {
  if (!dirty) latest.current = { ...latest.current, resume: view.resume };
  displayed.current = {
    ...displayed.current,
    job: view.job,
    templates: view.templates,
    stopReason,
  };
  documentActions.setLoadError(null);
  documentActions.setJob(view.job);
  documentActions.setTemplates(view.templates);
  if (!dirty) documentActions.setResume(view.resume);
  updateStopReason(documentActions.setStopReason, stopReason);
  if (dirty && view.resume?.updatedAt !== latest.current.resume?.updatedAt) {
    conflicted.current = true;
    saveActions.setSaveStatus("failed");
    saveActions.setSaveError(CONFLICT_ERROR);
  }
}

interface ResumeReadSnapshot extends ResumeReadMetadata {
  jobId: number;
  draft: ResumeDraft | null;
  drawing: DrawingState | null;
}

export function showRetainedResume(
  {
    reads: { latest, displayed },
    edits: { conflicted },
    documentActions,
    saveActions,
  }: ResumeReadState,
  { jobId, draft, drawing, stopReason, view }: ResumeReadSnapshot,
  retained: { resume: StoredResume; draft: ResumeDraft },
) {
  const hasConflict = view.resume?.updatedAt !== retained.resume.updatedAt;
  conflicted.current = hasConflict;
  latest.current = { jobId, resume: retained.resume, draft, dirty: true };
  displayed.current = {
    job: view.job,
    templates: view.templates,
    drawing,
    stopReason,
  };
  documentActions.setLoadError(null);
  documentActions.setJob(view.job);
  documentActions.setTemplates(view.templates);
  documentActions.setResume(retained.resume);
  documentActions.setDraft(draft);
  saveActions.setDirty(true);
  documentActions.setDrawing(drawing);
  updateStopReason(documentActions.setStopReason, stopReason);
  if (hasConflict) {
    saveActions.setSaveStatus("failed");
    saveActions.setSaveError(CONFLICT_ERROR);
  } else {
    saveActions.setSaveStatus("saved");
    saveActions.setSaveError(null);
  }
}

export function showCleanResume(
  {
    reads: { latest, displayed },
    edits: { history, conflicted },
    documentActions,
    saveActions,
  }: ResumeReadState,
  { jobId, draft, drawing, stopReason, view }: ResumeReadSnapshot,
) {
  history.current = emptyHistory();
  conflicted.current = false;
  latest.current = { jobId, resume: view.resume, draft, dirty: false };
  displayed.current = {
    job: view.job,
    templates: view.templates,
    drawing,
    stopReason,
  };
  documentActions.setLoadError(null);
  saveActions.setSaveError(null);
  saveActions.setSaveStatus("saved");
  saveActions.setDirty(false);
  documentActions.setJob(view.job);
  documentActions.setTemplates(view.templates);
  documentActions.setResume(view.resume);
  documentActions.setDraft(draft);
  documentActions.setDrawing(drawing);
  updateStopReason(documentActions.setStopReason, stopReason);
}
