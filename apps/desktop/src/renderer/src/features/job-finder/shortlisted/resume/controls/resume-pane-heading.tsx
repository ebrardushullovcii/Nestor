import type { ResumePaneProps, PaneSnapshot } from "../resume-pane-model";
import type {
  JobDetail,
  ResumeDraft,
  ShortlistedApplication,
} from "@nestor/contracts";
import type { ReactNode } from "react";
import { type StoredResume } from "@nestor/contracts";
import { HintTip } from "@renderer/components/ui/tooltip";
import { ResumeJobMenu } from "../../job/resume-job-menu";
import { DetailSheetBack } from "../../../lists";
import {
  waitsOnAnswersLabel,
  type shortlistedBadge,
} from "../../../shared/resume/resume-format";
import { ShortlistStatusMark } from "../../job/shortlist-status-mark";
import { ShortlistJobDetailsButton } from "../../job/shortlist-job-details";

interface ResumePaneHeadingProps {
  props: ResumePaneProps;
  reviewing: boolean;
  job: JobDetail;
  whereText: string;
  displayed: PaneSnapshot;
  draft: ResumeDraft | null;
  actions: ReactNode;
  status: ReturnType<typeof shortlistedBadge>;
  onDemand: boolean;
  effectiveApplication: ShortlistedApplication | null;
  postingResult: NonNullable<StoredResume["postingResult"]> | undefined;
}

export function ResumePaneHeading({
  props,
  reviewing,
  job,
  whereText,
  displayed,
  draft,
  actions,
  status,
  onDemand,
  effectiveApplication,
  postingResult,
}: ResumePaneHeadingProps) {
  return (
    <header className="flex min-w-0 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        {/* Many actions take their own row before they squeeze the title. */}
        <div className="min-w-0 flex-1 basis-64">
          {/* "Back to the list" sits midway beside the title and employer. */}
          <div className="flex min-w-0 items-center gap-2 [&>[data-detail-sheet-back]]:-ml-2 [&>[data-detail-sheet-back]]:border-b-0 [&>[data-detail-sheet-back]]:p-0">
            {props.onBack && !reviewing ? (
              <DetailSheetBack onBack={props.onBack} />
            ) : null}
            <div className="min-w-0 flex-1">
              <h2
                className="line-clamp-3 min-w-0 break-words font-display text-(length:--text-title) leading-5 text-(--text-headline)"
                title={job.title}
              >
                {job.title}
              </h2>
              <ResumeEmployerSummary
                employerNeedsYou={displayed.employerNeedsYou}
                job={job}
                props={props}
                status={reviewing ? null : status}
                whereText={whereText}
              />
            </div>
          </div>
        </div>
        <div className="ml-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1">
          {/* Autosave says so quietly at the start of the utilities. Its
                room is held, so a burst of typing moves nothing. A job with
                no editable draft has nothing to save and holds no room. */}
          {draft ? (
            <span className="inline-grid shrink-0 text-xs text-foreground-muted">
              <span
                aria-hidden="true"
                className="invisible col-start-1 row-start-1"
              >
                Saving…
              </span>
              <span
                aria-live="polite"
                className="col-start-1 row-start-1"
                data-resume-save-status
              >
                {displayed.saveStatus !== "failed" &&
                (displayed.dirty || displayed.saveStatus === "saving")
                  ? "Saving…"
                  : null}
              </span>
            </span>
          ) : null}
          {(Boolean(draft) || !onDemand || effectiveApplication) && (
            <ShortlistJobDetailsButton
              key={job.id}
              job={job}
              postingResult={postingResult}
            />
          )}
          {reviewing ? (
            <ResumeJobMenu
              key={job.id}
              url={job.url}
              onMoveBack={props.onMoveBack}
            />
          ) : null}
          {actions}
        </div>
      </div>
      {props.bulkActive ? (
        <p className="text-xs text-foreground-muted" data-open-job-scope>
          Actions here affect only this job. Use the list for selected jobs.
        </p>
      ) : null}
    </header>
  );
}

function ResumeEmployerSummary({
  employerNeedsYou,
  job,
  props,
  status,
  whereText,
}: {
  employerNeedsYou: PaneSnapshot["employerNeedsYou"];
  job: JobDetail;
  /** What happened to this application, said where the job is named. */
  status: ReturnType<typeof shortlistedBadge> | null;
  props: ResumePaneProps;
  whereText: string;
}) {
  // What the job's row says: answers it waits on come before an earlier
  // attempt's ending, which the notes under the title still tell.
  const waits = waitsOnAnswersLabel(employerNeedsYou);
  const shown =
    status && waits ? { label: waits, tone: "warning" as const } : status;
  return (
    <p className="flex min-w-0 items-baseline text-sm text-foreground-soft">
      {/* The employer is never cut before the place: the location
                gives way first. */}
      {job.company ? (
        props.onFilterCompany ? (
          <button
            className="-my-0.5 inline-flex min-h-6 min-w-6 max-w-full shrink-0 items-center whitespace-nowrap rounded-(--radius-small) font-medium text-foreground underline-offset-2 hover:underline focus-ring"
            data-detail-company
            data-filter-company-trigger
            onClick={() => props.onFilterCompany?.(job.company)}
            title={`Show all shortlisted jobs from ${job.company}`}
            type="button"
          >
            {job.company}
          </button>
        ) : (
          <HintTip content={whereText}>
            <span
              className="max-w-full shrink-0 whitespace-nowrap font-medium text-foreground"
              data-detail-company
            >
              {job.company}
            </span>
          </HintTip>
        )
      ) : null}
      {job.company && job.location ? (
        <span aria-hidden="true" className="shrink-0 px-1.5">
          ·
        </span>
      ) : null}
      {job.location ? (
        // Cut first when the line is short: the hover says it whole (D3).
        <HintTip content={whereText}>
          <span className="min-w-0 truncate text-foreground-muted">
            {job.location}
          </span>
        </HintTip>
      ) : null}
      {shown ? (
        <span className="ml-3 shrink-0">
          <ShortlistStatusMark
            key={`${shown.tone}:${shown.label}`}
            label={shown.label}
            tone={shown.tone}
          />
        </span>
      ) : null}
    </p>
  );
}
