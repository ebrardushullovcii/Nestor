import type { JobDetail, ResumeDraft, ResumeLevel } from "@nestor/contracts";
import type { shortlistedBadge } from "../shared/resume-format";
import type { Dispatch, SetStateAction } from "react";
import type { useOriginalResumeFile } from "./original-resume";
import type { ResumePaneProps } from "./resume-pane-model";
import { type StoredResume } from "@nestor/contracts";
import { FileText, RotateCcw } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { ShortlistStatusMark } from "./shortlist-status-mark";
import { ResumeJobMenu } from "./resume-job-menu";
import { CoverLetterToggle } from "./shortlisted-cover-letter";

interface ResumeDocumentControlsProps {
  job: JobDetail;
  status: ReturnType<typeof shortlistedBadge>;
  letterReady: boolean;
  draft: ResumeDraft | null;
  setExpandedReview: (value: string | null) => void;
  setLetterOpen: Dispatch<SetStateAction<boolean>>;
  showLetter: boolean;
  letterSaved: { jobId: number; saved: boolean } | null;
  busy: boolean;
  exportingFormat: "pdf" | "docx" | null;
  download: (format: "pdf" | "docx") => Promise<void>;
  level: ResumeLevel | null;
  pendingLevel: ResumeLevel | null;
  originalFile: ReturnType<typeof useOriginalResumeFile>;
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
  letterReady,
  draft,
  setExpandedReview,
  setLetterOpen,
  showLetter,
  letterSaved,
  busy,
  exportingFormat,
  download,
  level,
  pendingLevel,
  originalFile,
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
      {/* What happened to this application sits with the decision
                it is about, never inside the level switcher where it read
                as a fifth level. */}
      <ShortlistStatusMark
        key={`${status.tone}:${status.label}`}
        label={status.label}
        tone={status.tone}
      />
      {letterReady && !draft ? (
        <CoverLetterToggle
          onToggle={() => {
            setExpandedReview(null);
            setLetterOpen((open) => !open);
          }}
          open={showLetter}
          saved={letterSaved?.jobId === job.id && letterSaved.saved}
        />
      ) : null}
      <ResumeJobMenu
        key={job.id}
        url={job.url}
        onMoveBack={props.onMoveBack}
        {...(draft
          ? { exportOptions: { busy, format: exportingFormat, download } }
          : {})}
      />
      {!draft && level === "original" && pendingLevel === null ? (
        // Original sends the imported file itself, so the file action
        // opens that file instead of drawing a PDF of it.
        <Button
          disabled={!originalFile.file}
          onClick={() => void originalFile.open()}
          size="toolbar"
          title={originalFile.file?.fileName}
          variant="ghost"
        >
          <FileText aria-hidden />
          Open file
        </Button>
      ) : null}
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
