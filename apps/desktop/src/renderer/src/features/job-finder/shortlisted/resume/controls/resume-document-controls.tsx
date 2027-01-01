import type { JobDetail, ResumeDraft } from "@nestor/contracts";
import type { shortlistedBadge } from "../../../shared/resume/resume-format";
import type { ResumePaneProps } from "../resume-pane-model";
import { type StoredResume } from "@nestor/contracts";
import { RotateCcw } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { ResumeJobMenu } from "../../job/resume-job-menu";

interface ResumeDocumentControlsProps {
  job: JobDetail;
  status: ReturnType<typeof shortlistedBadge>;
  draft: ResumeDraft | null;
  busy: boolean;
  exportingFormat: "pdf" | "docx" | null;
  download: (format: "pdf" | "docx") => Promise<void>;
  resume: StoredResume | null;
  applyHasTakenOver: boolean | null | undefined;
  paused: boolean;
  props: ResumePaneProps;
  requestResume: () => Promise<StoredResume | null>;
  postingResult: NonNullable<StoredResume["postingResult"]> | null | undefined;
  recoverableRead: boolean | undefined;
}

export function ResumeDocumentControls({
  job,
  status,
  draft,
  busy,
  exportingFormat,
  download,
  resume,
  applyHasTakenOver,
  paused,
  props,
  requestResume,
  postingResult,
  recoverableRead,
}: ResumeDocumentControlsProps) {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-0.5 empty:hidden @min-[40rem]/resume:flex-nowrap"
      // The job and the status this pane shows for it, for checks
      // that hold it against the job's row.
      data-resume-pane-job={job.id}
      data-resume-pane-status={status.label}
      data-resume-toolbar-tools
    >
      <ResumeJobMenu
        key={job.id}
        url={job.url}
        onMoveBack={props.onMoveBack}
        {...(draft
          ? { exportOptions: { busy, format: exportingFormat, download } }
          : {})}
      />
      {(resume?.state === "failed" && !applyHasTakenOver) || paused ? (
        <Button
          disabled={busy || props.applying}
          onClick={() => void requestResume()}
          size="toolbar"
          variant="soft"
        >
          <RotateCcw aria-hidden />
          {postingResult || recoverableRead
            ? "Recheck posting"
            : resume?.failure?.kind === "ai_access"
              ? "Try again"
              : "Write again"}
        </Button>
      ) : null}
    </div>
  );
}
