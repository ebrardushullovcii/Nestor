import type { ResumeEditorState } from "./use-resume-view-state";
import { useEffect } from "react";
import type { DrawingState } from "./resume-view-state";
import { writeResumeCache } from "./resume-view-cache";
import {
  isSupersededPreviewError,
  PREVIEW_DELAY_MS,
} from "./resume-preview-drawing";
import { describeError } from "../notices/resume-command-error";

interface ResumePreviewDrawingInput {
  document: ResumeEditorState["document"];
  documentActions: ResumeEditorState["documentActions"];
  reads: ResumeEditorState["reads"];
  edits: ResumeEditorState["edits"];
  jobId: number | null;
}

export function useResumePreviewDrawing({
  document,
  documentActions,
  reads,
  edits,
  jobId,
}: ResumePreviewDrawingInput) {
  const { draft, job, previewRequest } = document;
  const { setDrawing } = documentActions;
  const { latest, displayed, dirtyWhileHidden } = reads;
  const { unsaved } = edits;

  useEffect(() => {
    if (
      jobId === null ||
      !draft ||
      job?.id !== jobId ||
      latest.current.draft !== draft
    )
      return;
    const currentDrawing = displayed.current.drawing;
    if (currentDrawing?.jobId === jobId && currentDrawing.draft === draft)
      return;
    let active = true;
    const isCurrent = () =>
      active &&
      latest.current.jobId === jobId &&
      latest.current.draft === draft;
    const timer = setTimeout(
      () => {
        window.nestor.resumes.preview(jobId, draft).then(
          (next) => {
            if (!isCurrent()) return;
            const nextDrawing: DrawingState = {
              jobId,
              draft,
              page: next,
              error: null,
            };
            displayed.current = {
              ...displayed.current,
              drawing: nextDrawing,
            };
            setDrawing(nextDrawing);
            const currentJob = displayed.current.job;
            const currentResume = latest.current.resume;
            if (
              !latest.current.dirty &&
              !unsaved.current.has(jobId) &&
              !dirtyWhileHidden.current &&
              currentJob?.id === jobId &&
              currentResume !== null &&
              currentResume.draft !== null
            ) {
              writeResumeCache(jobId, {
                job: currentJob,
                resume: currentResume,
                templates: displayed.current.templates,
                draft: currentResume.draft,
                page: next,
                stopReason: displayed.current.stopReason,
              });
            }
          },
          (error: unknown) => {
            if (!isCurrent() || isSupersededPreviewError(error)) return;
            const nextDrawing: DrawingState = {
              jobId,
              draft,
              page: null,
              error: describeError(error),
            };
            displayed.current = {
              ...displayed.current,
              drawing: nextDrawing,
            };
            setDrawing(nextDrawing);
          },
        );
      },
      latest.current.dirty ? PREVIEW_DELAY_MS : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [jobId, job?.id, draft, previewRequest]);
}
