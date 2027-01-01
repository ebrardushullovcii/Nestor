import {
  type ApplyJobSkip,
  type ApplicationWorkState,
} from "@nestor/contracts";
import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { POSTING_LABEL } from "../../shared/resume/resume-format";

const existingApplication: Record<ApplicationWorkState, string> = {
  queued: "This application is already queued.",
  running: "Apply is already working on this job.",
  needs_you: "This application is waiting for you.",
  ready: "This application is ready to send.",
  submitting: "This application is being sent.",
  submitted: "This application was already sent.",
  stopped: "This application was stopped.",
  skipped: "Apply already skipped this posting.",
  blocked: "This application is blocked.",
  failed: "An earlier application failed.",
  uncertain: "An earlier send has an uncertain outcome.",
  closed: "The posting is closed.",
};

function skippedApplyReason(job: ApplyJobSkip): string {
  switch (job.reason) {
    case "job_missing":
      return "This job no longer exists.";
    case "job_moved":
      return "This job has left Shortlisted.";
    case "resume_waiting":
      return job.detail || "Its resume is still being written.";
    case "resume_approval_required":
      return (
        job.detail ||
        "Review the proposed assumptions and approve this Aggressive resume before applying."
      );
    case "resume_failed":
    case "application_exists":
      if (job.postingResult)
        return `${POSTING_LABEL[job.postingResult.category]}. ${job.postingResult.reason}`;
      // An Apply-ready read failure can also have an existing application.
      // The receipt carries its state and detail, but no recoverableRead flag.
      return [
        job.applicationState
          ? existingApplication[job.applicationState]
          : job.reason === "resume_failed"
            ? "Resume writing failed."
            : "An application already exists for this job.",
        job.detail,
      ]
        .filter(Boolean)
        .join(" ");
    case "employer_needs_you":
      return (
        job.detail ||
        "This employer already has unresolved Needs you items on sibling applications."
      );
    case "employer_pacing_limit":
      return (
        job.detail ||
        "Reached your per-employer weekly pacing limit. Change this in Settings > Applying."
      );
    case "site_quota_cooldown":
      return (
        job.detail ||
        "This site reported an application quota limit and is paused briefly."
      );
  }
}

export function ShortlistApplySkips({
  applySkips,
  jobsText,
  setApplySkips,
}: {
  applySkips: ApplyJobSkip[];
  jobsText: (count: number, capped?: boolean) => string;
  setApplySkips: (value: ApplyJobSkip[]) => void;
}) {
  return applySkips.length > 0 ? (
    <div className="flex min-w-0 items-start justify-between gap-2 text-xs">
      <details className="min-w-0 flex-1">
        <summary className="w-fit cursor-pointer text-foreground">
          {`${jobsText(applySkips.length)} ${applySkips.length === 1 ? "wasn’t" : "weren’t"} queued`}
        </summary>
        <ul className="mt-1 grid max-h-36 gap-2 overflow-auto pl-4">
          {applySkips.map((job) => (
            <li key={job.jobId}>
              <strong>
                {job.title ?? `Job #${job.jobId}`}
                {job.company ? ` at ${job.company}` : ""}
              </strong>
              <p className="text-foreground-muted">{skippedApplyReason(job)}</p>
            </li>
          ))}
        </ul>
      </details>
      <Button
        aria-label="Dismiss skipped jobs notice"
        onClick={() => setApplySkips([])}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  ) : null;
}
