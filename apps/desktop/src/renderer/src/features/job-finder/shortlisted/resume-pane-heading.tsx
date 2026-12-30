import type { ResumePaneProps, PaneSnapshot } from "./resume-pane-model";
import type {
  JobDetail,
  ResumeDraft,
  ShortlistedApplication,
} from "@nestor/contracts";
import type { useResume } from "./use-resume";
import { type StoredResume } from "@nestor/contracts";
import { ExternalLink, Undo2, Redo2, ArrowLeftToLine } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { openUrlInJobFinderBrowser } from "../shared/open-outside-links";
import { DetailSheetBack, modShortcut } from "../lists";
import { ShortlistJobDetailsButton } from "./shortlist-job-details";

interface ResumePaneHeadingProps {
  props: ResumePaneProps;
  reviewing: boolean;
  job: JobDetail;
  whereText: string;
  displayed: PaneSnapshot;
  draft: ResumeDraft | null;
  writing: boolean;
  busy: boolean;
  view: ReturnType<typeof useResume>;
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
  writing,
  busy,
  view,
  onDemand,
  effectiveApplication,
  postingResult,
}: ResumePaneHeadingProps) {
  return (
    <header className="flex min-w-0 flex-col">
      {/* Centred, so "Back to the list" sits on the title's line (a
            one-line title) or midway beside two, never a few pixels low. */}
      <div className="flex min-w-0 items-center gap-2 [&>[data-detail-sheet-back]]:-ml-2 [&>[data-detail-sheet-back]]:border-b-0 [&>[data-detail-sheet-back]]:p-0">
        {props.onBack && !reviewing ? (
          <DetailSheetBack onBack={props.onBack} />
        ) : null}
        <h2
          className="line-clamp-2 min-w-0 flex-1 break-words font-display text-(length:--text-title) leading-5 text-(--text-headline)"
          title={job.title}
        >
          {job.title}
        </h2>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <ResumeEmployerSummary job={job} props={props} whereText={whereText} />
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {/* Autosave says so quietly at the start of the utilities. Its
                room is held, so a burst of typing moves nothing. */}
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
          {draft && !writing ? (
            <>
              <Button
                aria-label="Undo resume edit"
                disabled={busy || !view.undo}
                onClick={() => view.undo?.()}
                size="icon-xs"
                title={`Undo resume edit (${modShortcut("Z")})`}
                type="button"
                variant="ghost"
              >
                <Undo2 aria-hidden />
              </Button>
              <Button
                aria-label="Redo resume edit"
                disabled={busy || !view.redo}
                onClick={() => view.redo?.()}
                size="icon-xs"
                title={`Redo resume edit (${modShortcut("Shift + Z")})`}
                type="button"
                variant="ghost"
              >
                <Redo2 aria-hidden />
              </Button>
              <span
                aria-hidden="true"
                className="mx-1 h-4 w-px shrink-0 bg-(--surface-panel-border)"
              />
            </>
          ) : null}
          {(Boolean(draft) || !onDemand || effectiveApplication) && (
            <ShortlistJobDetailsButton
              key={job.id}
              job={job}
              postingResult={postingResult}
            />
          )}
          {/* Icon only below 56rem (the 1280 split), so the second line
                never crowds the employer or wraps. */}
          <Button
            aria-label="Open the listing"
            onClick={() => openUrlInJobFinderBrowser(job.url)}
            size="xs"
            title="Open the listing"
            variant="ghost"
          >
            <ExternalLink aria-hidden />
            <span className="hidden @min-[56rem]/resume:inline">Listing</span>
          </Button>
          <Button
            aria-label="Move back to Find jobs"
            onClick={props.onMoveBack}
            size="xs"
            title="Move back to Find jobs"
            variant="ghost"
          >
            <ArrowLeftToLine aria-hidden />
            <span className="hidden @min-[56rem]/resume:inline">Move back</span>
          </Button>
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
  job,
  props,
  whereText,
}: {
  job: JobDetail;
  props: ResumePaneProps;
  whereText: string;
}) {
  return (
    <p className="flex min-w-0 flex-1 items-baseline text-sm text-foreground-soft">
      {/* The employer is never cut before the place: the location
                gives way first. */}
      {job.company ? (
        props.onFilterCompany ? (
          <button
            className="-my-0.5 inline-flex min-h-6 min-w-6 max-w-full shrink-0 items-center truncate rounded-(--radius-small) font-medium text-foreground underline-offset-2 hover:underline focus-ring"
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
              className="max-w-full shrink-0 truncate font-medium text-foreground"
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
    </p>
  );
}
