import type { JobDetail, ResumePostingResult } from "@nestor/contracts";
import { BriefcaseBusiness } from "lucide-react";
import { useCallback, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useJobFinderOverlayOwnership } from "../../shared/navigation/job-finder-overlay-ownership";
import { cleanDescription } from "../../lists";
import {
  JobEligibilityNotice,
  JobFitEvidence,
  JobRequirements,
  PostingDates,
  RelatedPostings,
} from "../../lists/job-evidence";
import { EarlierApplications } from "../../lists/earlier-applications";
import {
  EXCLUSION_KIND_LABEL,
  POSTING_LABEL,
} from "../../shared/resume/resume-format";

const EMPLOYMENT_TYPE_LABELS: Readonly<Record<string, string>> = {
  fulltime: "Full-time",
  full_time: "Full-time",
  "full-time": "Full-time",
  parttime: "Part-time",
  part_time: "Part-time",
  "part-time": "Part-time",
  fulltime_permanent: "Full-time · Permanent",
  full_time_permanent: "Full-time · Permanent",
  parttime_permanent: "Part-time · Permanent",
  part_time_permanent: "Part-time · Permanent",
  fulltime_contract: "Full-time · Contract",
  full_time_contract: "Full-time · Contract",
  parttime_contract: "Part-time · Contract",
  part_time_contract: "Part-time · Contract",
  fulltime_temporary: "Full-time · Temporary",
  full_time_temporary: "Full-time · Temporary",
  parttime_temporary: "Part-time · Temporary",
  part_time_temporary: "Part-time · Temporary",
  permanent: "Permanent",
  contract: "Contract",
  contractor: "Contractor",
  temporary: "Temporary",
  temp: "Temporary",
  internship: "Internship",
  intern: "Internship",
  freelance: "Freelance",
  seasonal: "Seasonal",
  volunteer: "Volunteer",
};

const EMPLOYMENT_SCHEDULE_TOKENS: Readonly<Record<string, string>> = {
  fulltime: "Full-time",
  parttime: "Part-time",
};

function titleCaseToken(token: string): string {
  const lower = token.toLowerCase();
  if (EMPLOYMENT_SCHEDULE_TOKENS[lower])
    return EMPLOYMENT_SCHEDULE_TOKENS[lower];
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** Humanizes raw listing enums such as `fulltime_permanent` into plain prose. */
export function formatEmploymentType(
  raw: string | null | undefined,
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const key = trimmed.toLowerCase().replace(/\s+/gu, "_");
  const exact = EMPLOYMENT_TYPE_LABELS[key];
  if (exact) return exact;
  if (!trimmed.includes("_") && !/^[a-z]+(?:-[a-z]+)+$/u.test(trimmed)) {
    return trimmed;
  }
  const parts = trimmed
    .split(/[_-]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return trimmed;
  // Combine adjacent `full` + `time` or `part` + `time` tokens.
  const merged: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i]!.toLowerCase();
    const next = parts[i + 1]?.toLowerCase();
    if ((cur === "full" || cur === "part") && next === "time") {
      merged.push(cur === "full" ? "Full-time" : "Part-time");
      i += 1;
    } else {
      merged.push(titleCaseToken(parts[i]!));
    }
  }
  if (
    merged.length === 2 &&
    (merged[0] === "Full-time" || merged[0] === "Part-time")
  ) {
    return `${merged[0]} · ${merged[1]}`;
  }
  return merged.join(" ");
}

function formatSeniority(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (!trimmed.includes("_")) return trimmed;
  return trimmed.split(/_+/u).filter(Boolean).map(titleCaseToken).join(" ");
}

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
  const facts = [
    formatEmploymentType(job.employmentType),
    job.salaryText,
    formatSeniority(job.seniority),
  ]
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
      <EarlierApplications job={job} />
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
      <ShortlistPostingDescription
        job={job}
        description={description}
        summary={summary}
      />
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
  const eligibilityNote = postingResult
    ? null
    : job.fit?.limit?.kind === "eligibility_unconfirmed"
      ? "Eligibility unclear"
      : job.fit?.limit?.kind === "eligibility"
        ? "Eligibility concern"
        : null;
  // The dot's meaning in one plain sentence: what the fit read found about
  // eligibility, and where the full explanation lives.
  const explanation = job.fit?.eligibility?.explanation.trim();
  const hint = eligibilityNote
    ? `${eligibilityNote}: ${
        explanation ||
        (job.fit?.limit?.kind === "eligibility_unconfirmed"
          ? "the posting doesn’t say clearly whether you can work where it requires."
          : "the posting may require work authorization or a location you haven’t listed.")
      } Open Job details for the full posting.`
    : "Read the full posting, its requirements and why it fits";
  return (
    <>
      <HintTip content={hint}>
        <Button
          aria-haspopup="dialog"
          aria-label={
            eligibilityNote
              ? `Job details (${eligibilityNote.toLowerCase()})`
              : "Job details"
          }
          onClick={() => setOpen(true)}
          size="toolbar"
          variant="ghost"
        >
          <BriefcaseBusiness aria-hidden />
          <span className="hidden @2xl/resume:inline">Job details</span>
          {eligibilityNote ? (
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
              data-eligibility-dot=""
            />
          ) : null}
        </Button>
      </HintTip>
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

function ShortlistPostingDescription({
  description,
  summary,
  job,
}: {
  description: string[];
  summary: string | undefined;
  job: JobDetail;
}) {
  return description.length > 0 ? (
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
  ) : null;
}
