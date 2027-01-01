import {
  type EmployerNeedsYouSummary,
  type JobDetail,
  type ResumeCommandOutputs,
  type ResumeDraft,
  type ResumePreviewResult,
  type ShortlistedApplication,
  type StoredResume,
} from "@nestor/contracts";
import { type BesideList } from "../../lists";
import type { StopReason } from "../job/application-stop-reason";
import { type SaveStatus } from "./loading/resume-view-state";
import { type useResume } from "./use-resume";

type ResumeTemplates = ResumeCommandOutputs["get_resume"]["templates"];

export interface PaneSnapshot {
  job: JobDetail;
  resume: StoredResume | null;
  rawDraft: ResumeDraft | null;
  templates: ResumeTemplates;
  preview: ResumePreviewResult | null;
  previewError: string | null;
  dirty: boolean;
  saveStatus: SaveStatus;
  saveError: string | null;
  loadError: string | null;
  stopReason: StopReason | null;
  canApply: boolean | undefined;
  application: ShortlistedApplication | null;
  endedLabel: string | undefined;
  employerNeedsYou: EmployerNeedsYouSummary | null;
  eligibilityNote: string | null;
}

export interface ResumePaneProps {
  view: ReturnType<typeof useResume>;
  sendsAutomatically: boolean;
  canApply?: boolean | undefined;
  /** Apply's open work on this job, which replaces Apply while it runs. */
  application?: ShortlistedApplication | null;
  /** How this job's earlier application ended, when its row names it. */
  endedLabel?: string | undefined;
  /** Unresolved Needs you items currently holding up sibling applications at this employer. */
  employerNeedsYou?: EmployerNeedsYouSummary | null;
  onApprove: () => void;
  /** Approves the resume and immediately queues Apply (`Cmd+Enter`). */
  onApproveAndApply?: () => void;
  approving: boolean;
  approvingAndApplying?: boolean;
  onApply: () => void;
  applying: boolean;
  onMoveBack: () => void;
  /** Stacked under a sheet: closes the sheet back to the list. */
  onBack?: () => void;
  /** The list (or this job) is still loading: a skeleton, not "pick a job". */
  listLoading?: boolean;
  /** The list beside it: with nothing in it, there is nothing to pick. */
  list?: BesideList;
  /** Rows are ticked: the bulk bar holds the filled action; this one steps down. */
  bulkActive?: boolean;
  /** Why the person may not be eligible for this role, from the posting or fit. */
  eligibilityNote?: string | null;
  /** Called with the committed snapshot's job id so the list highlight flips in the same frame. */
  onDisplayedJobIdChange?: ((id: number | null) => void) | undefined;
  /** Filters the Shortlisted list to all jobs from this employer. */
  onFilterCompany?: ((company: string) => void) | undefined;
}
