import type { DailyPreparationReason, DailyRunReport } from "@nestor/contracts";
import { ArrowUpRight } from "lucide-react";

import { Button } from "@renderer/components/ui/button";
import { savedJobHref } from "../shared/job-finder-route-hrefs";

const reasons = {
  place: ["Location restriction", "Location restrictions"],
  closed: ["Posting closed", "Closed postings"],
  person_exclusion: ["Eligibility restriction", "Eligibility restrictions"],
  not_a_listing: ["No open application", "No open application"],
  mismatch: ["Different role", "Different roles"],
  posting_unverified: ["Posting unverified", "Unverified postings"],
  job_moved: ["Job moved", "Jobs moved"],
  job_missing: ["Job unavailable", "Unavailable jobs"],
  application_exists: ["Already in Applications", "Already in Applications"],
  employer_needs_you: ["Employer step open", "Open employer steps"],
  site_quota_cooldown: ["Site quota", "Site quotas"],
  employer_pacing_limit: ["Weekly employer limit", "Weekly employer limits"],
  resume_waiting: ["Resume pending", "Pending resumes"],
  resume_failed: ["Writing failure", "Writing failures"],
  resume_approval_required: ["Needs approval", "Need approval"],
  not_queued: ["Not queued", "Other jobs"],
} satisfies Record<DailyPreparationReason, [string, string]>;

export function DailyPreparationDetails({
  preparation,
  finished,
  offset,
  pageSize,
  open,
  onPage,
  updating,
}: {
  preparation: DailyRunReport["preparation"];
  finished: boolean;
  offset: number;
  pageSize: number;
  open: (target: string) => void;
  onPage: (offset: number) => void;
  updating: boolean;
}) {
  const { total, counts, jobs, missing } = preparation;
  const n = total + missing;
  if (!n) return null;
  return (
    <details
      data-daily-preparation
      className="rounded-(--radius-control) border border-(--surface-panel-border) px-3 py-2"
    >
      <summary className="focus-ring cursor-pointer font-medium">
        {n} shortlisted {n === 1 ? "job" : "jobs"}{" "}
        {finished ? "didn’t reach Apply" : "still outside Apply"}
      </summary>
      <div className="mt-2 grid gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-foreground-soft">
          {(Object.keys(counts) as DailyPreparationReason[]).map((key) => (
            <span key={key}>
              {reasons[key][counts[key] === 1 ? 0 : 1]} · {counts[key]}
            </span>
          ))}
        </div>
        {missing > 0 && (
          <p className="text-foreground-soft">
            No saved details for {missing} {missing === 1 ? "job" : "jobs"}.
          </p>
        )}
        {jobs.some((job) => job.source === "current") && finished && (
          <p className="text-foreground-soft">
            Rows marked “Now” show the latest status because the original reason
            wasn’t saved.
          </p>
        )}
        <div
          className="divide-y divide-(--surface-panel-border)"
          aria-busy={updating}
        >
          {jobs.map((job) => (
            <details
              key={job.jobId}
              data-daily-preparation-job={job.jobId}
              className="py-2"
            >
              <summary className="focus-ring cursor-pointer break-words">
                <span className="font-medium">{job.title}</span> · {job.company}
                <span className="block text-foreground-soft">
                  {job.source === "current" && finished ? "Now · " : ""}
                  {reasons[job.reason][0]}
                </span>
              </summary>
              {job.detail && <p className="mt-1 break-words">{job.detail}</p>}
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => open(savedJobHref(job.jobId, job.stage))}
              >
                Open job <ArrowUpRight className="size-3" aria-hidden="true" />
              </Button>
            </details>
          ))}
        </div>
        {total > pageSize && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={updating || !offset}
              onClick={() => onPage(Math.max(0, offset - pageSize))}
            >
              Previous jobs
            </Button>
            <span>
              {offset + 1}–{offset + jobs.length} of {total}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={updating || offset + pageSize >= total}
              onClick={() => onPage(offset + pageSize)}
            >
              More jobs
            </Button>
          </div>
        )}
      </div>
    </details>
  );
}
