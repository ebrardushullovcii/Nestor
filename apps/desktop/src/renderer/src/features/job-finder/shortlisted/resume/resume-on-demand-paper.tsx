import type { JobDetail, ResumeLevel } from "@nestor/contracts";
import type { ResumePaneProps } from "./resume-pane-model";
import { type StoredResume } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { ShortlistJobDetails } from "../job/shortlist-job-details";

interface ResumeOnDemandPaperProps {
  job: JobDetail;
  staleQueued: boolean;
  writeRequested: number | null;
  shownLevel: ResumeLevel | null;
  resumeName: string;
  busy: boolean;
  props: ResumePaneProps;
  requestResume: () => Promise<StoredResume | null>;
}

export function ResumeOnDemandPaper({
  job,
  staleQueued,
  writeRequested,
  shownLevel,
  resumeName,
  busy,
  props,
  requestResume,
}: ResumeOnDemandPaperProps) {
  return (
    <div
      className="min-h-0 flex-1 overflow-auto overscroll-contain border-t border-(--surface-panel-border) pb-3"
      data-resume-on-demand
      key={job.id}
    >
      {!staleQueued ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-(--surface-panel-border) py-3">
          <p
            className="min-w-44 flex-1 text-sm text-foreground-soft"
            role="status"
          >
            {writeRequested === job.id
              ? "Resume requested. You can review it here when it’s ready."
              : shownLevel === "aggressive"
                ? "Aggressive resumes require your review and approval before Apply can use them. Write the draft here to review its proposed assumptions first."
                : shownLevel
                  ? `Nestor will write the ${resumeName} when you apply. You can also review it first.`
                  : "Apply uses your default resume level from Settings."}
          </p>
          {writeRequested !== job.id ? (
            <Button
              disabled={busy || props.applying}
              onClick={() => void requestResume()}
              size="toolbar"
              variant="soft"
            >
              {shownLevel ? "Write resume now" : "Prepare resume now"}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ShortlistJobDetails job={job} />
    </div>
  );
}
