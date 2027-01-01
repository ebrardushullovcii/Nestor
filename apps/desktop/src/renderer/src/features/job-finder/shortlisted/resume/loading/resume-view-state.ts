import type {
  JobDetail,
  ResumeCommandOutputs,
  ResumeDraft,
  ResumePreviewResult,
  StoredResume,
} from "@nestor/contracts";
import type { StopReason } from "../../job/application-stop-reason";

/** How long after the last edit the draft saves itself. */
export const SAVE_DELAY_MS = 800;

export const CONFLICT_ERROR =
  "The saved resume changed elsewhere. Your typing is kept. Save your edits to replace the saved content, or load the saved resume.";

export type ResumeTemplates = ResumeCommandOutputs["get_resume"]["templates"];

export interface DrawingState {
  jobId: number;
  draft: ResumeDraft;
  page: ResumePreviewResult | null;
  error: string | null;
}

export type SaveStatus = "saved" | "saving" | "failed";

export interface CurrentResumeView {
  jobId: number | null;
  resume: StoredResume | null;
  draft: ResumeDraft | null;
  dirty: boolean;
}

export interface DisplayedResumeView {
  job: JobDetail | null;
  templates: ResumeTemplates;
  drawing: DrawingState | null;
  stopReason: StopReason | null;
}
