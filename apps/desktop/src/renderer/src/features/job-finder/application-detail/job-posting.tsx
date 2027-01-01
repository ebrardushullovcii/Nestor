import { type ReactNode, useId } from "react";
import { isWebPageUrl, type JobDetail } from "@nestor/contracts";
import { ExternalLink } from "lucide-react";

import { Disclosure } from "@renderer/components/ui/disclosure";
import { CopyButton } from "../shared/tools/copy-button";
import { openUrlInJobFinderBrowser } from "../shared/navigation/open-outside-links";
import {
  Fit,
  cleanDescription,
  describeAge,
  describeWorkModes,
} from "../lists";

import { formatDay } from "./tracking/tracker-format";
import { formatEmploymentType } from "../shared/format-employment-type";

/** "jobs.example.com/roles/123": enough of an address to know where it goes. */
function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/$/u, "");
    return `${parsed.host.replace(/^www\./u, "")}${path}`;
  } catch {
    return url;
  }
}

function PostingLink(props: { url: string; label: string }) {
  return (
    <button
      className="group/link inline-flex max-w-full min-w-0 items-baseline gap-1.5 rounded-(--radius-small) text-left text-(--link) outline-none hover:text-(--link-hover) focus-ring"
      onClick={() => openUrlInJobFinderBrowser(props.url)}
      title={props.url}
      type="button"
    >
      <span className="sr-only">{props.label}: </span>
      <span className="min-w-0 truncate underline decoration-from-font underline-offset-4">
        {shortUrl(props.url)}
      </span>
      <ExternalLink
        aria-hidden
        className="size-3.5 shrink-0 translate-y-0.5 opacity-75"
      />
    </button>
  );
}

function Fact(props: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-foreground-soft">{props.label}</dt>
      <dd className="min-w-0 wrap-anywhere text-foreground">
        {props.children}
      </dd>
    </div>
  );
}

export function isRecordedEmployerForm(url: string, form: URL | null): boolean {
  if (!form) return false;
  // A listing link may add a query or fragment to the recorded form URL.
  const candidate = URL.parse(url);
  return (
    candidate?.origin === form.origin && candidate.pathname === form.pathname
  );
}

/**
 * The job as Nestor saved it: where it was posted, the pages to go back to,
 * its terms, the fit and the full listing text, kept here so it can be read
 * again before an interview even after the employer takes it down.
 */
export function JobPosting(props: {
  job: JobDetail;
  formUrl: string | null;
  hideFormLinks: boolean;
}) {
  const headingId = useId();
  const { job, formUrl: recordedFormUrl, hideFormLinks } = props;
  const { sightings, isHiddenForm, listingUrl, applyUrl, formUrl } =
    postingLinks({ recordedFormUrl, hideFormLinks, job });
  const terms = [
    formatEmploymentType(job.employmentType),
    job.seniority,
  ].filter((value): value is string => Boolean(value));
  const posted = describeAge(job.postedAt);
  const score = job.fit?.score ?? job.fitScore;
  const fitSummary = job.fit?.summary || job.fitSummary;
  const paragraphs = job.description.trim()
    ? cleanDescription(job.description, job)
    : job.summary
      ? [job.summary]
      : [];
  const savedText = paragraphs.join("\n\n");

  return (
    <section
      aria-labelledby={headingId}
      className="grid min-w-0 gap-4 text-sm"
      data-job-posting
      data-record-section="job"
    >
      <h3
        className="font-display text-(length:--text-heading-3) font-semibold text-(--text-headline) outline-none"
        id={headingId}
        tabIndex={-1}
      >
        Job posting
      </h3>
      <dl className="grid min-w-0 grid-cols-[minmax(6.5rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2">
        <JobPostingLinks
          sightings={sightings}
          isHiddenForm={isHiddenForm}
          listingUrl={listingUrl}
          applyUrl={applyUrl}
          formUrl={formUrl}
        />
        <JobPostingFacts
          job={job}
          terms={terms}
          posted={posted}
          score={score}
          fitSummary={fitSummary}
        />
      </dl>
      {paragraphs.length > 0 ? (
        <Disclosure
          contentClassName="grid gap-3"
          data-saved-description
          key={job.id}
          summary="Saved job description"
          summaryClassName="-ml-2"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-foreground-muted">
              Nestor’s copy of the listing. It stays here if the employer takes
              the posting down.
            </p>
            <CopyButton label="Copy description" size="xs" text={savedText} />
          </div>
          <div className="grid max-w-prose gap-2.5 text-(length:--text-description) leading-6 text-foreground-soft">
            {paragraphs.map((paragraph, index) => (
              <p className="whitespace-pre-line wrap-anywhere" key={index}>
                {paragraph}
              </p>
            ))}
          </div>
        </Disclosure>
      ) : null}
    </section>
  );
}

function postingLinks({
  recordedFormUrl,
  hideFormLinks,
  job,
}: {
  recordedFormUrl: string | null;
  hideFormLinks: boolean;
  job: JobDetail;
}) {
  const form = recordedFormUrl ? URL.parse(recordedFormUrl) : null;
  const isHiddenForm = (url: string) =>
    hideFormLinks && isRecordedEmployerForm(url, form);
  const listingUrl = job.url;
  // "Posted on" names boards: a board that listed the job at two addresses
  // (a re-post, a slug change) is named once, by the address that opens.
  const byBoard = new Map<string, { sourceLabel: string; url: string }>();
  for (const sighting of job.sightings) {
    const kept = byBoard.get(sighting.sourceLabel);
    if (
      !kept ||
      (isHiddenForm(kept.url) && !isHiddenForm(sighting.url)) ||
      (sighting.url === listingUrl && !isHiddenForm(sighting.url))
    )
      byBoard.set(sighting.sourceLabel, sighting);
  }
  const sightings =
    byBoard.size > 0
      ? [...byBoard.values()]
      : [{ sourceLabel: job.sourceLabel, url: job.url }];
  const applyUrl =
    job.applyUrl &&
    isWebPageUrl(job.applyUrl) &&
    job.applyUrl !== listingUrl &&
    job.applyUrl !== recordedFormUrl &&
    !(hideFormLinks && !form) &&
    !isHiddenForm(job.applyUrl)
      ? job.applyUrl
      : null;
  const formUrl =
    !hideFormLinks && recordedFormUrl !== listingUrl ? recordedFormUrl : null;

  return { sightings, isHiddenForm, listingUrl, applyUrl, formUrl };
}

function JobPostingLinks({
  sightings,
  isHiddenForm,
  listingUrl,
  applyUrl,
  formUrl,
}: {
  sightings: { sourceLabel: string; url: string }[];
  isHiddenForm: (url: string) => boolean;
  listingUrl: string;
  applyUrl: string | null;
  formUrl: string | null;
}) {
  return (
    <>
      <Fact label="Posted on">
        {sightings.length > 1 ? (
          <span className="flex min-w-0 flex-wrap gap-x-1.5">
            {sightings.map((sighting, index) => (
              <span className="min-w-0" key={sighting.url}>
                {isHiddenForm(sighting.url) ? (
                  <span>{sighting.sourceLabel}</span>
                ) : (
                  <button
                    className="text-(--link) underline decoration-from-font underline-offset-4 outline-none hover:text-(--link-hover) focus-ring"
                    onClick={() => openUrlInJobFinderBrowser(sighting.url)}
                    title={sighting.url}
                    type="button"
                  >
                    {sighting.sourceLabel}
                  </button>
                )}
                {index < sightings.length - 1 ? (
                  <>
                    <span aria-hidden="true" className="text-foreground-muted">
                      ,
                    </span>
                    {/* Keeps the next board's name apart when read aloud. */}{" "}
                  </>
                ) : null}
              </span>
            ))}
          </span>
        ) : (
          <span className="font-medium">{sightings[0]?.sourceLabel}</span>
        )}
      </Fact>
      {!isHiddenForm(listingUrl) ? (
        <Fact label="Original listing">
          <PostingLink label="Original listing" url={listingUrl} />
        </Fact>
      ) : null}
      {applyUrl ? (
        <Fact label="Apply page">
          <PostingLink label="Apply page" url={applyUrl} />
        </Fact>
      ) : null}
      {/* The page Apply recorded the form on. It can be a job board's
    form rather than the employer's own site. */}
      {formUrl ? (
        <Fact label="Application form">
          <PostingLink label="Application form" url={formUrl} />
        </Fact>
      ) : null}
    </>
  );
}

function JobPostingFacts({
  job,
  terms,
  posted,
  score,
  fitSummary,
}: {
  job: JobDetail;
  terms: string[];
  posted: string | null;
  score: number | null;
  fitSummary: string | null;
}) {
  return (
    <>
      {job.location.trim() ? (
        <Fact label="Location">{job.location}</Fact>
      ) : null}
      {job.workModes.length > 0 ? (
        <Fact label="Work">{describeWorkModes(job.workModes)}</Fact>
      ) : null}
      {job.salaryText ? <Fact label="Salary">{job.salaryText}</Fact> : null}
      {terms.length > 0 ? <Fact label="Role">{terms.join(" · ")}</Fact> : null}
      <Fact label={posted ? "Posted" : "Found"}>
        {posted
          ? `${formatDay(job.postedAt)} · ${posted}`
          : formatDay(job.foundAt)}
      </Fact>
      {score !== null ? (
        <Fact label="Fit">
          <span className="grid min-w-0 gap-1">
            <Fit
              className="justify-self-start"
              score={score}
              stage={job.stage}
              stale={job.fitStale === true}
            />
            {fitSummary ? (
              <span className="max-w-prose text-foreground-soft">
                {fitSummary}
              </span>
            ) : null}
          </span>
        </Fact>
      ) : null}
    </>
  );
}
