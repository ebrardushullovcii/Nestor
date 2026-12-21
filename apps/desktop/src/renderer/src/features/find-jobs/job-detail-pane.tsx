import { HintTip } from "@renderer/components/ui/tooltip";
import type { JobDetail, JobRow, TriageStage } from "@nestor/contracts";
import { ExternalLink } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef } from "react";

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
  describeDay,
  describeFullDay,
  describeScoredAt,
  describeWhere,
  getCleanedDescription,
  useJobDetail,
} from "@renderer/features/job-lists";
import type { TriageAction } from "./triage-actions";
import { SavedFitHistory } from "./saved-fit-history";
import { formatEmploymentType } from "@renderer/features/job-finder/lib/format-employment-type";
import {
  describeEmployerPacing,
  describeEmployerPacingHint,
} from "@renderer/features/job-lists/job-format";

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
  /** No listing address yet (the row preview before details arrive). */
  listingDisabled?: boolean;
  onMove: (to: TriageStage) => void;
  onOpenListing: () => void;
  onShowInList?: (() => void) | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.actions.map((action, index) => (
        <Button
          // The keycap is decoration: the name is the action alone
          // ("Shortlist", not "ShortlistS"), the key is its shortcut.
          // Never disabled while the next job's details load: the move acts
          // on the chosen row (as its key does), and a disabled flip here
          // fades the filled Shortlist through a washed-out midpoint.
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
            className="ml-1 rounded-(--radius-small) border border-current/45 px-1 font-sans text-(length:--text-tiny)"
          >
            {action.key.toUpperCase()}
          </kbd>
        </Button>
      ))}
      <Button
        disabled={props.listingDisabled}
        onClick={props.onOpenListing}
        size="sm"
        title="Open listing · O"
        type="button"
        variant="ghost"
      >
        <ExternalLink aria-hidden="true" />
        Open listing
      </Button>
      {props.onShowInList ? (
        <Button
          data-find-jobs-show-selected
          onClick={props.onShowInList}
          size="sm"
          title="Scroll the list back to this job"
          type="button"
          variant="ghost"
        >
          Show in list
        </Button>
      ) : null}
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
  onShowInList?: (() => void) | undefined;
  /** Filters the Find jobs list to all roles from this employer. */
  onFilterCompany?: ((company: string) => void) | undefined;
  /** Hides all roles matching the current stage from this employer (with Undo). */
  onHideCompany?: ((company: string) => void) | undefined;
  /** Called with the rendered detail's job id so the list highlight flips in the same frame. */
  onDisplayedJobIdChange?: ((id: number | null) => void) | undefined;
  /** Called when a fresh job detail loads so the list row reflects live fit scores in place. */
  onLoadedJob?: ((job: JobDetail) => void) | undefined;
  /** Row summary for `jobId` so a background re-sort never flashes a removed job beside a new row. */
  fallbackRow?: JobRow | null | undefined;
  /** Checks whether a previously shown job id is still present in the visible list. */
  isRowInList?: ((id: number) => boolean) | undefined;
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
  // If a background refresh pushed the old job out of the list, drop it once
  // and switch immediately to the incoming row's identity while its details
  // finish loading — never flashing the removed job beside a new highlight.
  const shown = useRef(loaded);
  if (loaded) shown.current = loaded;
  if (props.jobId === null) shown.current = null;
  if (
    !loaded &&
    shown.current &&
    props.jobId !== null &&
    shown.current.id !== props.jobId &&
    props.isRowInList &&
    !props.isRowInList(shown.current.id)
  ) {
    shown.current = null;
  }
  const fallbackJob: JobDetail | null =
    !loaded &&
    !shown.current &&
    props.fallbackRow &&
    props.fallbackRow.id === props.jobId
      ? {
          ...props.fallbackRow,
          url: "",
          applyUrl: null,
          seenAt: props.fallbackRow.foundAt,
          description: "",
          summary: null,
          seniority: null,
          employmentType: null,
          salary: null,
          facts: {
            keySkills: [],
            responsibilities: [],
            minimumQualifications: [],
            preferredQualifications: [],
            benefits: [],
            department: null,
            team: null,
            employerDomain: null,
            atsProvider: null,
          },
          fit: null,
          sightings: [],
        }
      : null;
  // Review can change the entire result set. Never show the previous job
  // or its actions while a different match is loading.
  const job =
    props.reviewText === undefined
      ? (loaded ?? shown.current ?? fallbackJob)
      : loaded;
  const switchingJob = Boolean(
    props.jobId !== null && (!loaded || loaded.id !== props.jobId),
  );
  const onDisplayedJobIdChangeRef = useRef(props.onDisplayedJobIdChange);
  onDisplayedJobIdChangeRef.current = props.onDisplayedJobIdChange;
  const displayedJobId = job?.id ?? null;
  useLayoutEffect(() => {
    onDisplayedJobIdChangeRef.current?.(displayedJobId);
  }, [displayedJobId]);
  const onLoadedJobRef = useRef(props.onLoadedJob);
  onLoadedJobRef.current = props.onLoadedJob;
  useEffect(() => {
    if (loaded) onLoadedJobRef.current?.(loaded);
  }, [loaded]);
  // Only the chosen job's own listing opens: while the next job's details
  // load, the last job drawn must not open in its place.
  const jobUrlRef = useRef("");
  jobUrlRef.current = !switchingJob ? (job?.url ?? "") : "";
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

  const isFallbackPreview = !loaded && job === fallbackJob;
  const score = job.fit?.score ?? job.fitScore;
  // One date in the header, said once: when the listing says it was
  // posted, or else the day Nestor found it. The page text each date came
  // from waits further down, under "Where these dates come from".
  const postedDay = describeDay(job.postedAt);
  const foundDay = describeDay(job.foundAt);
  const scoredAgeMs = job.fit?.scoredAt
    ? Date.now() - Date.parse(job.fit.scoredAt)
    : Number.NaN;
  const scored =
    job.fit &&
    !(job.fitStale === true && Number.isFinite(scoredAgeMs) && scoredAgeMs < 10 * 60_000)
      ? describeScoredAt(job.fit.scoredAt)
      : null;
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
    postedDay
      ? `Posted ${postedDay}`
      : foundDay
        ? `Found ${foundDay} · posting date unknown`
        : null,
    listedOn,
  ].filter(Boolean);
  const description = getCleanedDescription(job);
  // The employer's weekly limit comes with the list row, not the details.
  const pacingRow =
    props.fallbackRow?.id === job.id ? props.fallbackRow : job;
  const pacing = describeEmployerPacing(pacingRow);
  const pacingHint = describeEmployerPacingHint(pacingRow);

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
      <header
        className="grid shrink-0 gap-3 border-b border-(--surface-panel-border) px-6 py-5"
        data-detail-header-job-id={job.id}
      >
        <div className="grid min-w-0 gap-1 wrap-anywhere">
          <h2 className="font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
            {job.title}
          </h2>
          <p className="text-(length:--text-description) text-foreground-soft">
            {job.company && props.onFilterCompany ? (
              <>
                <button
                  className="inline rounded-(--radius-small) py-1 text-left font-medium text-foreground underline-offset-2 hover:underline focus-ring"
                  data-filter-company-trigger
                  onClick={() => props.onFilterCompany?.(job.company)}
                  title={`Show all ${job.stage === "hidden" ? "hidden" : job.stage === "shortlisted" ? "shortlisted" : "found"} jobs from ${job.company}`}
                  type="button"
                >
                  {job.company}
                </button>
                {(() => {
                  const rest = describeWhere({ ...job, company: "" });
                  return rest ? ` · ${rest}` : null;
                })()}
              </>
            ) : (
              describeWhere(job)
            )}
          </p>
          {facts.length > 0 ? (
            <p className="-ml-1 flex flex-wrap items-center gap-x-3.5 gap-y-0.5 pl-1 text-(length:--text-small) text-foreground-muted [clip-path:inset(-4px_-4px_-4px_0)]">
              {facts.map((fact, index) => (
                <span className="relative max-w-full" key={`${index}:${fact}`}>
                  {index > 0 ? (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0 right-full w-3.5 text-center select-none"
                    >
                      {" · "}
                    </span>
                  ) : null}
                  {fact}
                </span>
              ))}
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
          {scored ? (
            <span
              className="text-(length:--text-small) tabular-nums text-foreground-muted"
              data-fit-scored-at
              title={`Fit worked out ${describeFullDay(job.fit?.scoredAt)}`}
            >
              {scored}
            </span>
          ) : null}
          {loaded?.fit?.eligibility &&
          loaded.fit.eligibility.assessment !== "compatible" ? (
            <span
              className="inline-flex items-center gap-1.5 text-(length:--text-small) text-foreground-soft"
              title={loaded.fit.eligibility.explanation}
            >
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
              />
              {loaded.fit.eligibility.assessment === "blocked"
                ? "Eligibility mismatch"
                : "Eligibility unclear"}
            </span>
          ) : null}
          {pacing ? (
            <HintTip content={pacingHint}>
              <span
                className="text-(length:--text-small) tabular-nums text-foreground-soft"
                data-employer-pacing
                tabIndex={0}
              >
                {pacing}
              </span>
            </HintTip>
          ) : null}
          {props.reviewText !== undefined &&
          props.onRescore &&
          !props.bulkActive ? (
            <HintTip content="Preview a fresh fit assessment for this job before you confirm.">
              <Button
                disabled={!loaded}
                onClick={() => props.onRescore?.(job.id)}
                size="xs"
                type="button"
                variant="outline"
              >
                Re-score this job
              </Button>
            </HintTip>
          ) : null}
        </div>
        <JobDetailActions
          actions={props.actions}
          bulkActive={Boolean(props.bulkActive)}
          listingDisabled={!job.url}
          onMove={props.onMove}
          onOpenListing={handleOpenListing}
          onShowInList={props.onShowInList}
        />
      </header>
      <div
        className="@container/detail grid min-h-0 flex-1 content-start gap-6 overflow-y-auto px-6 py-5"
        data-detail-body-job-id={job.id}
        data-detail-body-state={isFallbackPreview ? "fallback" : "loaded"}
        data-locked-pane-scroll-region
      >
        {isFallbackPreview ? (
          <div
            aria-label="Loading job details"
            className="grid content-start gap-4"
            data-job-detail-fallback-body
          >
            {job.fitSummary ? (
              <p className="max-w-prose text-(length:--text-description) leading-6 text-foreground">
                {job.fitSummary}
              </p>
            ) : null}
            <div aria-hidden="true" className="grid content-start gap-3">
              {["w-full", "w-11/12", "w-4/5", "w-full", "w-3/5"].map(
                (width, index) => (
                  <span
                    className={`block h-3.5 rounded-(--radius-small) bg-(--surface-well) ${width}`}
                    key={index}
                  />
                ),
              )}
            </div>
          </div>
        ) : null}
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
        {loaded?.relatedPostings?.length ? (
          <RelatedPostings
            job={loaded}
            key={`related-${loaded.id}`}
            {...(props.onFilterCompany
              ? { onFilterCompany: props.onFilterCompany }
              : {})}
            {...(props.onHideCompany && props.stage === "found"
              ? { onHideCompany: props.onHideCompany }
              : {})}
          />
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
        {/* Keep the multi-line eligibility explanation below the description
            so live background scoring completing never pushes "About this job"
            down mid-read; the compact status dot in the header signals it up top. */}
        {loaded && <JobEligibilityNotice job={loaded} />}
        {loaded && <PostingDates job={loaded} />}
      </div>
    </section>
  );
});
