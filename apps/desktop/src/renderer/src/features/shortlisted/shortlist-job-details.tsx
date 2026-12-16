import type { JobDetail, ResumePostingResult } from "@nestor/contracts";
import { BriefcaseBusiness } from "lucide-react";
import { useCallback, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { useJobFinderOverlayOwnership } from "@renderer/features/job-finder/lib/job-finder-overlay-ownership";
import { cleanDescription } from "@renderer/features/job-lists";
import {
  JobEligibilityNotice,
  JobFitEvidence,
  JobRequirements,
  PostingDates,
  RelatedPostings,
} from "@renderer/features/job-lists/job-evidence";
import { EXCLUSION_KIND_LABEL, POSTING_LABEL } from "./resume-format";

/** Use the same loaded record as the resume, including its fit and the employer's words. */
export function ShortlistJobDetails({
  job,
  onAsk,
  postingResult,
}: {
  job: JobDetail;
  postingResult?: ResumePostingResult | undefined;
  onAsk?: () => void;
}) {
  const description = cleanDescription(job.description, job);
  const facts = [job.employmentType, job.salaryText, job.seniority]
    .filter(Boolean)
    .join(" · ");
  const summary = job.summary?.trim();
  return (
    <div
      className="@container/detail grid min-w-0 gap-4 wrap-anywhere text-sm text-foreground-soft"
      data-shortlist-job-details
    >
      {postingResult ? (
        <section
          className="grid gap-1 border-b border-(--surface-panel-border) pb-3"
          role="status"
        >
          <h3 className="font-semibold text-foreground">
            {POSTING_LABEL[postingResult.category]}
            {postingResult.exclusionKind
              ? ` · ${EXCLUSION_KIND_LABEL[postingResult.exclusionKind]}`
              : ""}
          </h3>
          <p className="whitespace-pre-line">{postingResult.reason}</p>
          <p className="text-foreground-muted">
            Nestor stopped before writing. If the details have changed, recheck
            the posting to try again.
          </p>
        </section>
      ) : null}
      {/* The posting check read where this employer hires and who it takes.
          Its restriction replaces the earlier fit's "Eligibility unclear". */}
      {postingResult?.category === "place" ||
      postingResult?.category === "person_exclusion" ? null : (
        <JobEligibilityNotice job={job} {...(onAsk ? { onAsk } : {})} />
      )}
      <PostingDates job={job} showPublished />
      <RelatedPostings
        job={job}
        key={job.id}
        {...(onAsk ? { onLeave: onAsk } : {})}
      />
      {facts && <p>{facts}</p>}
      {job.fit ? (
        <section className="grid gap-2">
          <h3 className="font-semibold text-foreground">
            {postingResult || job.fitStale ? "Earlier score" : "Fit"} ·{" "}
            {job.fit.score}
          </h3>
          <JobFitEvidence job={job} />
        </section>
      ) : null}
      {summary &&
        summary !== job.fit?.summary &&
        !description.includes(summary) && (
          <p className="max-w-prose whitespace-pre-line leading-6">{summary}</p>
        )}
      <JobRequirements job={job} />
      {description.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="font-semibold text-foreground">About this job</h3>
          {description.map((line, i) => (
            <p className="max-w-prose whitespace-pre-line leading-6" key={i}>
              {line}
            </p>
          ))}
        </section>
      ) : !summary &&
        !job.fit &&
        !job.facts.minimumQualifications.length &&
        !job.facts.responsibilities.length ? (
        <p>Open the listing for the full job description.</p>
      ) : null}
    </div>
  );
}

/** Keep the editor (including any unsaved text) mounted while reading the job. */
export function ShortlistJobDetailsButton({
  job,
  postingResult,
}: {
  job: JobDetail;
  postingResult?: ResumePostingResult | undefined;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useJobFinderOverlayOwnership({ active: open, close, modal: true });
  const label = postingResult
    ? "Job details"
    : job.fit?.limit?.kind === "eligibility_unconfirmed"
      ? "Eligibility unclear"
      : job.fit?.limit?.kind === "eligibility"
        ? "Eligibility concern"
        : "Job details";
  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-label={label}
        onClick={() => setOpen(true)}
        size="toolbar"
        title={label}
        variant="ghost"
      >
        <BriefcaseBusiness aria-hidden />
        <span
          className={
            label === "Job details" ? "hidden @2xl/resume:inline" : undefined
          }
        >
          {label}
        </span>
      </Button>
      <Dialog
        open={open}
        onClose={close}
        size="lg"
        title={job.title}
        description={[job.company, job.location].filter(Boolean).join(" · ")}
      >
        {open ? (
          <ShortlistJobDetails
            job={job}
            postingResult={postingResult}
            onAsk={close}
          />
        ) : null}
      </Dialog>
    </>
  );
}
