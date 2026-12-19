import type { TriageStage } from "@nestor/contracts";
import { ExternalLink } from "lucide-react";
import { memo, useCallback, useRef } from "react";

import { Button } from "@renderer/components/ui/button";
import { useDetailSwitchMotion } from "@renderer/lib/motion";
import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import {
  JobEligibilityNotice,
  JobFitEvidence,
  JobRequirements,
  PostingDates,
  RelatedPostings,
} from "@renderer/features/job-lists/job-evidence";
import { openUrlInJobFinderBrowser } from "@renderer/features/job-finder/components/open-outside-links";
import {
  DetailSheetBack,
  EmptyPane,
  type BesideList,
  ListReadError,
  Fit,
  useListDetailRegionId,
  describeAge,
  describeWhere,
  getCleanedDescription,
  useJobDetail,
} from "@renderer/features/job-lists";
import type { TriageAction } from "./triage-actions";
import { SavedFitHistory } from "./saved-fit-history";
import { formatEmploymentType } from "@renderer/features/job-finder/lib/format-employment-type";

/**
 * The detail pane while a job loads, laid out block for block like the
 * loaded one: the header with title, place, facts and the two moves, then
 * the fit line and a few paragraphs.
 */
export function JobDetailSkeleton(props: { immediate?: boolean }) {
  const detailId = useListDetailRegionId();
  return (
    <section
      aria-busy="true"
      aria-label="Job details"
      className="surface-panel-shell flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
      data-job-detail-skeleton
      id={detailId}
    >
      <LoadingPlaceholder immediate={props.immediate ?? false}>
        <div className="grid shrink-0 gap-3 border-b border-(--surface-panel-border) px-6 py-5">
          <div className="grid gap-1">
            <div className="flex min-h-[1lh] items-center text-(length:--text-heading-2) leading-snug">
              <span className="skeleton block h-[0.8em] w-2/3" />
            </div>
            <div className="flex min-h-[1lh] items-center text-(length:--text-description)">
              <span className="skeleton block h-[0.8em] w-2/5" />
            </div>
            <div className="flex min-h-[1lh] items-center text-(length:--text-small)">
              <span className="skeleton block h-[0.8em] w-1/2" />
            </div>
          </div>
          <div className="flex min-h-[1lh] items-center text-(length:--text-heading-3)">
            <span className="skeleton block h-[0.8em] w-36" />
          </div>
          <div className="flex items-center gap-2">
            <span className="skeleton block h-8 w-28" />
            <span className="skeleton block h-8 w-20" />
            <span className="skeleton block h-8 w-28" />
          </div>
        </div>
        <div className="grid content-start gap-3 px-6 py-5">
          {["w-full", "w-11/12", "w-4/5", "w-full", "w-3/5"].map(
            (width, index) => (
              <span className={`skeleton block h-3.5 ${width}`} key={index} />
            ),
          )}
        </div>
      </LoadingPlaceholder>
    </section>
  );
}

const JobDetailActions = memo(function JobDetailActions(props: {
  actions: readonly TriageAction[];
  bulkActive: boolean;
  onMove: (to: TriageStage) => void;
  onOpenListing: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.actions.map((action, index) => (
        <Button
          // The keycap is decoration: the name is the action alone
          // ("Shortlist", not "ShortlistS"), the key is its shortcut.
          aria-keyshortcuts={action.key.toUpperCase()}
          key={action.to}
          onClick={() => props.onMove(action.to)}
          size="sm"
          title={`${action.label} · ${action.key.toUpperCase()}`}
          type="button"
          variant={index === 0 && !props.bulkActive ? "primary" : "outline"}
        >
          {action.label}
          <kbd
            aria-hidden="true"
            className="ml-1 rounded-(--radius-small) border border-current/30 px-1 font-sans text-(length:--text-tiny) opacity-70"
          >
            {action.key.toUpperCase()}
          </kbd>
        </Button>
      ))}
      <Button
        onClick={props.onOpenListing}
        size="sm"
        title="Open listing · O"
        type="button"
        variant="ghost"
      >
        <ExternalLink aria-hidden="true" />
        Open listing
      </Button>
    </div>
  );
});

/**
 * The detail half of Find jobs: what the job is, why it fits or not, where
 * it is listed, and the one or two moves that make sense from its stage.
 */
export const JobDetailPane = memo(function JobDetailPane(props: {
  sourceIds?: readonly string[] | undefined;
  reviewText?: string | undefined;
  onRescore?: (id: number) => void;
  jobId: number | null;
  stage: TriageStage;
  actions: readonly TriageAction[];
  onMove: (to: TriageStage) => void;
  /** The list is still loading: no "pick a job" while a job is on its way. */
  listLoading?: boolean;
  /** Stacked under a sheet: closes the sheet back to the list. */
  onBack?: () => void;
  /**
   * Rows are ticked: the bulk bar's "Shortlist 3" is the filled action, so
   * this job's own move steps down to outline.
   */
  bulkActive?: boolean;
  /** The list beside it: with nothing in it, there is nothing to pick. */
  list?: BesideList;
  /** The screen's first list read is still under way. */
  firstRead?: boolean;
}) {
  const detailId = useListDetailRegionId();
  const { job: loaded, error, retry } = useJobDetail(props.jobId);
  // Moving with J/K keeps the last job drawn until the next one arrives (a
  // few milliseconds), so the pane does not blink to a skeleton on every key.
  const shown = useRef(loaded);
  if (loaded) shown.current = loaded;
  if (props.jobId === null) shown.current = null;
  // Review can change the entire result set. Never show the previous job
  // or its actions while a different match is loading.
  const job =
    props.reviewText === undefined ? (loaded ?? shown.current) : loaded;
  const jobUrlRef = useRef(job?.url ?? "");
  jobUrlRef.current = job?.url ?? "";
  const handleOpenListing = useCallback(() => {
    if (jobUrlRef.current) openUrlInJobFinderBrowser(jobUrlRef.current);
  }, []);
  // Another job settles into the pane (J/K, a row click) rather than
  // snapping in; the job already shown never moves.
  const detailRef = useRef<HTMLElement>(null);
  useDetailSwitchMotion(detailRef, job?.id ?? null);
  if (props.jobId === null) {
    // The screen's first read: the list paints its placeholder rows at once,
    // so the pane beside them does too, rather than an empty box. The same
    // instance stays shown while the first job's details arrive. A later
    // tab or filter switch keeps the short wait before any placeholder.
    if (props.listLoading)
      return <JobDetailSkeleton immediate={props.firstRead ?? false} />;
    return (
      <EmptyPane className="h-full" label="Job details" list={props.list}>
        Pick a job to see it here.
      </EmptyPane>
    );
  }
  if (!job && error)
    return (
      <EmptyPane className="h-full" label="Job details" state>
        <ListReadError
          error={error}
          kept={null}
          onRetry={retry}
          what="This job"
        />
      </EmptyPane>
    );
  // A job opened by a link or remembered from before can be asked for while
  // the screen's first read runs: the same first-frame placeholder.
  if (!job) return <JobDetailSkeleton immediate={props.firstRead ?? false} />;

  // The row and the details read the same score.
  const score = job.fit?.score ?? job.fitScore;
  const posted = describeAge(job.postedAt);
  const sourceCount =
    job.sightings.length <= 1
      ? job.sightings.length
      : new Set(job.sightings.map((sighting) => sighting.sourceId)).size;
  const listedOn =
    sourceCount > 1
      ? `Listed on ${sourceCount} sites`
      : `Listed on ${job.sightings[0]?.sourceLabel ?? job.sourceLabel}`;
  const facts = [
    job.salaryText,
    formatEmploymentType(job.employmentType),
    job.seniority,
    posted
      ? `Posted ${posted}`
      : `Found ${describeAge(job.foundAt) ?? ""} · ${job.facts.postingDateEvidence ? "Exact posting date unknown" : "Posting date unknown"}`,
    listedOn,
  ].filter(Boolean);
  const description = getCleanedDescription(job);

  return (
    <section
      aria-busy={loaded ? undefined : true}
      aria-label="Job details"
      data-job-detail-id={job.id}
      ref={detailRef}
      className="surface-panel-shell flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
      id={detailId}
    >
      {props.onBack ? (
        // Stacked, the details are a sheet over the list: one way back to
        // it, with the open row still chosen and in view.
        <DetailSheetBack onBack={props.onBack} />
      ) : null}
      <header className="grid shrink-0 gap-3 border-b border-(--surface-panel-border) px-6 py-5">
        <div className="grid min-w-0 gap-1 wrap-anywhere">
          <h2 className="font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
            {job.title}
          </h2>
          <p className="text-(length:--text-description) text-foreground-soft">
            {describeWhere(job)}
          </p>
          {facts.length > 0 ? (
            <p className="text-(length:--text-small) text-foreground-muted">
              {facts.join(" · ")}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Fit
            className="justify-self-start"
            score={score}
            size="detail"
            stage={job.stage}
            stale={job.fitStale === true}
          />
          {props.reviewText !== undefined &&
          props.onRescore &&
          !props.bulkActive ? (
            <Button
              disabled={!loaded}
              onClick={() => props.onRescore?.(job.id)}
              size="xs"
              type="button"
              variant="outline"
            >
              Re-score this job
            </Button>
          ) : null}
        </div>
        <JobDetailActions
          actions={props.actions}
          bulkActive={Boolean(props.bulkActive)}
          onMove={props.onMove}
          onOpenListing={handleOpenListing}
        />
      </header>
      <div
        className="@container/detail grid min-h-0 flex-1 content-start gap-6 overflow-y-auto px-6 py-5"
        data-locked-pane-scroll-region
      >
        {job.stageNote ? (
          <p
            className="rounded-(--radius-field) border border-(--surface-panel-border) bg-secondary px-3 py-2 text-(length:--text-small) text-foreground-soft"
            data-hidden-owner={job.hideOwner ?? undefined}
          >
            {job.hideOwner === "ineligible_listing"
              ? `Hidden automatically: ${job.stageNote}`
              : `Hidden by the search: ${job.stageNote}`}
          </p>
        ) : null}
        {loaded && <JobEligibilityNotice job={loaded} />}
        {loaded && <PostingDates job={loaded} />}
        {loaded?.relatedPostings?.length ? (
          <RelatedPostings job={loaded} key={`related-${loaded.id}`} />
        ) : null}
        {props.reviewText !== undefined && loaded ? (
          <SavedFitHistory
            job={loaded}
            key={`history-${loaded.id}`}
            text={props.reviewText}
          />
        ) : null}
        <JobFitEvidence job={job} />
        {job.sightings.length > 1 ? (
          <div className="grid gap-1.5">
            <h3 className="text-(length:--text-small) font-semibold text-foreground">
              {listedOn}
            </h3>
            <ul className="grid gap-1 text-(length:--text-small)">
              {job.sightings.map((sighting) => (
                <li className="min-w-0 break-words" key={`${sighting.sourceId}\0${sighting.url}`}>
                  <button
                    title={sighting.url}
                    className="text-left text-(--link) underline-offset-4 hover:underline"
                    onClick={() => openUrlInJobFinderBrowser(sighting.url)}
                    type="button"
                  >
                    {sighting.sourceLabel}
                  </button>
                  {props.sourceIds?.includes(sighting.sourceId) ? (
                    <span className="text-foreground-muted">
                      {" "}
                      · In site filter
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <JobRequirements job={job} />
        {description.length > 0 ? (
          <div className="grid gap-1.5" data-job-description>
            <h3 className="text-(length:--text-small) font-semibold text-foreground">
              About this job
            </h3>
            <div className="flex max-w-prose flex-col gap-2.5 text-(length:--text-description) leading-6 text-foreground-soft">
              {description.map((paragraph, index) => (
                <p className="whitespace-pre-line break-words" key={index}>
                  {paragraph}
                </p>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
});
