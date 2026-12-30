import type { JobDetail } from "@nestor/contracts";
import {
  JobEligibilityNotice,
  JobFitEvidence,
  JobRequirements,
  PostingDates,
  RelatedPostings,
} from "../lists/job-evidence";
import { openUrlInJobFinderBrowser } from "../shared/open-outside-links";
import type { describeJobDetail } from "./describe-job-detail";
import type { JobDetailPaneProps } from "./job-detail-props";
import { SavedFitHistory } from "./saved-fit-history";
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
  );
}
