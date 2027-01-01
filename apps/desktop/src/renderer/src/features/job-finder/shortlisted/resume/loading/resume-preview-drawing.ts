import type { ResumeDraft } from "@nestor/contracts";
import type { DrawingState } from "./resume-view-state";
import { describeError } from "../notices/resume-command-error";

/** How long after the last edit the preview renders again. */
export const PREVIEW_DELAY_MS = 250;

export function reuseDrawing(
  current: DrawingState | null,
  jobId: number,
  isSwitchingJob: boolean,
  draft: ResumeDraft,
): DrawingState | null {
  if (
    isSwitchingJob ||
    !current ||
    current.jobId !== jobId ||
    current.page === null ||
    (current.draft !== draft &&
      JSON.stringify(current.draft) !== JSON.stringify(draft))
  )
    return null;
  return { jobId, draft, page: current.page, error: null };
}

export function isSupersededPreviewError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" ||
      /Resume preview was superseded\./iu.test(error.message))
  );
}

export async function renderPreview(
  jobId: number,
  draft: ResumeDraft,
): Promise<DrawingState | null> {
  try {
    const page = await window.nestor.resumes.preview(jobId, draft);
    return { jobId, draft, page, error: null };
  } catch (error) {
    if (isSupersededPreviewError(error)) return null;
    return { jobId, draft, page: null, error: describeError(error) };
  }
}
