import type { JobDetail } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { describeFullDay, Fit } from "../../lists";
import {
  JobEligibilityNotice,
  JobFitEvidence,
  JobRequirements,
  PostingDates,
  RelatedPostings,
} from "../../lists/job-evidence";
import { EarlierApplications } from "../../lists/earlier-applications";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import type { describeJobDetail } from "./describe-job-detail";
import type { JobDetailPaneProps } from "./job-detail-props";
import { SavedFitHistory } from "../fit/saved-fit-history";
import type { useDisplayedJobDetail } from "./use-displayed-job-detail";

export function renderJobDetailBody(input: {
  isFallbackPreview: boolean;
  props: JobDetailPaneProps;
  detail: Omit<ReturnType<typeof useDisplayedJobDetail>, "job">;
  job: JobDetail;
  facts: ReturnType<typeof describeJobDetail>;
}) {
  const { isFallbackPreview, props, job } = input;
  const { loaded } = input.detail;
  const { listedOn, description } = input.facts;
  return (
    <div
      className="@container/detail grid min-h-0 flex-1 content-start gap-6 overflow-y-auto px-6 pt-1 scroll-edge-shadow [--scroll-edge-inset:0px]"
      data-detail-body-job-id={job.id}
      data-detail-body-state={isFallbackPreview ? "fallback" : "loaded"}
      data-locked-pane-scroll-region
    >
      <JobFitWell input={input} />
      {isFallbackPreview ? (
        <div
          aria-label="Loading job details"
          className="grid content-start gap-4"
          data-job-detail-fallback-body
        >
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
          className="rounded-(--radius-field) bg-(--surface-well) px-3 py-2 text-(length:--text-small) text-foreground-soft"
          data-hidden-owner={job.hideOwner ?? undefined}
        >
          {job.hideOwner === "ineligible_listing"
            ? `Hidden automatically: ${job.stageNote}`
            : `Hidden by the search: ${job.stageNote}`}
        </p>
      ) : null}
      {loaded ? <EarlierApplications job={loaded} /> : null}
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
      {job.sightings.length > 1 ? (
        <div className="grid gap-1.5">
          <h3 className="text-(length:--text-small) font-semibold text-foreground">
            {listedOn}
          </h3>
          <ul className="grid gap-1 text-(length:--text-small)">
            {job.sightings.map((sighting) => (
              <li
                className="min-w-0 break-words"
                key={`${sighting.sourceId}\0${sighting.url}`}
              >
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
      <JobRequirements job={job} />
      {/* Keep the multi-line eligibility explanation below the description
            so live background scoring completing never pushes "About this job"
            down mid-read; the compact status dot in the header signals it up top. */}
      {loaded && <JobEligibilityNotice job={loaded} />}
      {loaded && <PostingDates job={loaded} />}
    </div>
  );
}

function JobFitWell({
  input,
}: {
  input: Parameters<typeof renderJobDetailBody>[0];
}) {
  const { job, props, isFallbackPreview } = input;
  const { loaded } = input.detail;
  const { score, scored, pacing, pacingHint } = input.facts;
  return (
    <div className="grid gap-3 rounded-(--radius-panel) bg-(--surface-well) p-4">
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
              variant="ghost"
            >
              Re-score this job
            </Button>
          </HintTip>
        ) : null}
      </div>

      {isFallbackPreview && job.fitSummary ? (
        <p className="max-w-prose text-(length:--text-description) leading-6 text-foreground">
          {job.fitSummary}
        </p>
      ) : null}
      <JobFitEvidence job={job} />
    </div>
  );
}
