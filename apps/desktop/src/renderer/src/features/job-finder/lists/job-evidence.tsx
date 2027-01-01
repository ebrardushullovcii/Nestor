import type { JobDetail } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useState } from "react";
import { Link } from "react-router-dom";
import { AskAssistantButton } from "../shared/tools/ask-assistant-button";
import { savedJobHref } from "../shared/navigation/job-finder-route-hrefs";
import { STAGE_LABEL } from "./job-format";

function FactList(props: { title: string; items: readonly string[] }) {
  if (props.items.length === 0) return null;
  return (
    <div className="grid gap-1.5">
      <h3 className="text-(length:--text-small) font-semibold text-foreground">
        {props.title}
      </h3>
      <ul className="grid list-disc gap-1 pl-5 text-(length:--text-description) leading-6 text-foreground-soft">
        {props.items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function JobFitEvidence({ job }: { job: JobDetail }) {
  if (!job.fit) return null;
  const hasReasonsOrGaps =
    job.fit.reasons.length > 0 || job.fit.gaps.length > 0;
  const hasDimensions = Boolean(
    job.fit.role || job.fit.preferences || job.fit.coverage,
  );
  return (
    <div className="grid gap-3" data-job-fit>
      {job.fit.summary ? (
        <p className="max-w-prose text-(length:--text-description) leading-6 text-foreground">
          {job.fit.summary}
        </p>
      ) : null}
      {job.fit.eligibility?.assessment === "compatible" && (
        <p
          className="max-w-prose text-(length:--text-small) leading-5 text-foreground-soft"
          data-fit-location
        >
          {job.fit.eligibility.explanation}
        </p>
      )}
      {hasReasonsOrGaps ? (
        <div className="grid gap-4 @xl/detail:grid-cols-2">
          <FactList items={job.fit.reasons} title="Why it fits" />
          <FactList items={job.fit.gaps} title="What's missing" />
        </div>
      ) : null}
      {hasDimensions ? (
        <div className="grid gap-4 @xl/detail:grid-cols-2 @4xl/detail:grid-cols-3">
          <FactList
            items={job.fit.role ? [job.fit.role.explanation] : []}
            title="Role"
          />
          <FactList
            items={job.fit.preferences ? [job.fit.preferences.explanation] : []}
            title="Preferences"
          />
          <FactList
            items={job.fit.coverage ? [job.fit.coverage.explanation] : []}
            title="Coverage"
          />
        </div>
      ) : null}
    </div>
  );
}

export function JobRequirements({ job }: { job: JobDetail }) {
  return (
    <>
      <FactList items={job.facts.responsibilities} title="What you'd do" />
      <FactList
        items={job.facts.minimumQualifications}
        title="What they ask for"
      />
      <FactList
        items={job.facts.preferredQualifications}
        title="Nice to have"
      />
    </>
  );
}

export function RelatedPostings({
  job,
  onLeave,
  onFilterCompany,
  onHideCompany,
}: {
  job: JobDetail;
  onLeave?: () => void;
  onFilterCompany?: (company: string) => void;
  onHideCompany?: (company: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const postings = job.relatedPostings;
  if (!postings?.length) return null;
  const applied = postings.filter((row) => row.stage === "applied").length;
  const alreadyApplied = postings.some(
    (row) => row.sharedPostingNumber && row.stage === "applied",
  );
  return (
    <details
      className="min-w-0 border-b border-(--surface-panel-border) pb-3 text-(length:--text-small)"
      data-related-postings
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold text-foreground">
        {alreadyApplied
          ? "You already applied to this posting"
          : postings.length === 1
            ? "1 similar posting at this employer"
            : `${postings.length.toLocaleString()} similar postings at this employer`}
        {!alreadyApplied && applied > 0 && (
          <span className="font-normal text-foreground-soft">
            {" · "}
            {applied.toLocaleString()} applied
          </span>
        )}
      </summary>
      {expanded && (
        <div className="mt-2 grid justify-items-start gap-2">
          <p className="text-foreground-soft">
            {postings.some((posting) => posting.sharedPostingNumber)
              ? "These saved jobs share a title or a board posting number. The employer may list one opening in several places or retitle it."
              : "These saved jobs share a title. The employer may list one opening in several places."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <AskAssistantButton
              label="Compare openings"
              mention={{
                kind: "job",
                id: String(job.id),
                label: job.title.slice(0, 300),
              }}
              {...(onLeave ? { onOpen: onLeave } : {})}
              prompt="Compare this job with the similar saved postings at this employer. Check the employer’s pages, requisition IDs, locations and my application history, including uncertain sends. Which are distinct, which might be the same opening, and where can I work? Link the evidence and flag anything unresolved. Don’t apply or change anything."
            />
            {job.company && onFilterCompany ? (
              <Button
                onClick={() => onFilterCompany(job.company)}
                size="compact"
                type="button"
                variant="ghost"
              >
                Show all from {job.company}
              </Button>
            ) : null}
            {job.company && onHideCompany ? (
              <Button
                onClick={() => onHideCompany(job.company)}
                size="compact"
                title={`Hide every Found job from ${job.company} (Undo available)`}
                type="button"
                variant="ghost"
              >
                Hide all from {job.company}
              </Button>
            ) : null}
          </div>
          <ul className="grid max-h-56 w-full divide-y divide-(--surface-panel-border) overflow-y-auto">
            {postings.map((posting) => (
              <li key={posting.id}>
                <Link
                  className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-(--link) underline-offset-4 hover:underline"
                  onClick={onLeave}
                  title={posting.url}
                  to={savedJobHref(posting.id, posting.stage)}
                >
                  <span className="min-w-0 wrap-anywhere">
                    {posting.title !== job.title && `${posting.title} · `}
                    {posting.location || "Location unspecified"} · #{posting.id}
                    {posting.sharedPostingNumber &&
                      ` · Same board posting ${posting.sharedPostingNumber}`}
                  </span>
                  <span className="text-foreground-soft">
                    {STAGE_LABEL[posting.stage]}
                    {posting.fitScore !== null &&
                      ` · Last score ${posting.fitScore}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

const observedDate = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** A stored `YYYY-MM-DD` day as a readable local date ("Dec 1, 2026"). */
function formatDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  if (!match) return day;
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  return Number.isFinite(date.getTime()) ? observedDate.format(date) : day;
}

/**
 * Where a job's dates come from, folded away under the details: the header
 * says the one date that matters ("Posted Dec 17"). Each page's own words
 * stay attached to the day the page was read, so "yesterday" is never
 * mistaken for today's yesterday.
 */
export function PostingDates({
  job,
  showPublished = false,
}: {
  job: JobDetail;
  showPublished?: boolean;
}) {
  const evidence = job.facts.postingDateEvidence;
  const card = evidence?.card;
  const detail = evidence?.detail;
  const published = job.postedAt?.slice(0, 10);
  const employer = job.facts.employerPosting?.postedAt?.slice(0, 10);
  const showEmployer = employer && (showPublished || employer !== published);
  const showDate = showPublished && published && published !== employer;
  if (!card && !detail && !showEmployer && !showDate) return null;
  const quotes = postingDateQuotes(card, detail);
  const postedLine = showDate ? (
    <p>
      Posted <time dateTime={published}>{formatDay(published)}</time>
    </p>
  ) : null;
  if (!card && !detail && !showEmployer)
    return (
      <section
        aria-label="Posting dates"
        className="text-(length:--text-small) text-foreground-soft"
      >
        {postedLine}
      </section>
    );
  return (
    <div className="grid min-w-0 gap-1 text-(length:--text-small) text-foreground-soft">
      {postedLine}
      <details className="min-w-0" data-posting-dates>
        <summary className="focus-ring w-fit cursor-pointer font-semibold text-foreground">
          Where these dates come from
        </summary>
        <section aria-label="Posting dates" className="mt-1.5 grid gap-1">
          {showEmployer && (
            <p>
              The employer’s page says it was posted{" "}
              <time dateTime={employer}>{formatDay(employer)}</time>
            </p>
          )}
          {quotes.map(([label, quote]) =>
            quote ? (
              <p className="wrap-anywhere" key={label}>
                {label} said “{quote.text}” when read on{" "}
                <time dateTime={quote.observedAt}>
                  {observedDate.format(new Date(quote.observedAt))}
                </time>
              </p>
            ) : null,
          )}
        </section>
      </details>
    </div>
  );
}

export function JobEligibilityNotice({
  job,
  onAsk,
}: {
  job: JobDetail;
  onAsk?: () => void;
}) {
  const limit = job.fit?.limit?.kind;
  if (limit !== "eligibility_unconfirmed" && limit !== "eligibility")
    return null;
  const employer = job.facts.employerPageLocation;
  const explanation = job.fit?.eligibility?.explanation;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--surface-panel-border) pb-3">
      <div className="min-w-40 flex-1 text-(length:--text-small)">
        <h3 className="font-semibold text-foreground">
          {limit === "eligibility_unconfirmed"
            ? "Eligibility unclear"
            : "Eligibility concern"}
        </h3>
        {explanation && (
          <p
            className="my-1 max-w-prose break-words text-foreground"
            data-fit-location
          >
            {explanation}
          </p>
        )}
        {renderEligibilityLocation(job, employer)}
        {!explanation && (
          <p className="text-foreground-soft">
            {limit === "eligibility_unconfirmed"
              ? "Check where the employer allows you to work and what permission you need."
              : "Check the employer’s requirements against your profile before applying."}
          </p>
        )}
      </div>
      <AskAssistantButton
        {...(onAsk ? { onOpen: onAsk } : {})}
        label="Check with Assistant"
        mention={{
          kind: "job",
          id: String(job.id),
          label: job.title.slice(0, 300),
        }}
        prompt="Check whether I can work in this role. Read the current posting, including location requirements beside the description. Distinguish what the employer says from board labels and the saved summary. Compare my home, relocation choices and work permission with the hiring regions, time zones and onsite visits. Cite the sources and flag anything you couldn’t verify. Don’t apply or change anything."
      />
    </div>
  );
}

type PostingQuote = NonNullable<
  JobDetail["facts"]["postingDateEvidence"]
>["card"];
function postingDateQuotes(card: PostingQuote, detail: PostingQuote) {
  const shared =
    card &&
    detail &&
    card.text === detail.text &&
    observedDate.format(new Date(card.observedAt)) ===
      observedDate.format(new Date(detail.observedAt));
  return shared
    ? ([["The board and the listing", detail]] as const)
    : ([
        ["The board", card],
        ["The listing", detail],
      ] as const);
}
function renderEligibilityLocation(
  job: JobDetail,
  employer: JobDetail["facts"]["employerPageLocation"],
) {
  const workplace = job.facts.employerPosting?.jobLocations.join(" · ");
  const listing = job.facts.listingLocation;
  const location = listing ?? job.location;
  const card = job.facts.listingCardText;
  return (
    <>
      {" "}
      {workplace && workplace !== employer?.quote && (
        <p className="break-words text-foreground-soft">
          Employer posting · {workplace}
        </p>
      )}
      {employer && (
        <p className="text-foreground-soft">
          The employer says “{employer.quote}”
        </p>
      )}
      {location &&
        location !== employer?.location &&
        location !== workplace && (
          <p className="break-words text-foreground-soft">
            {listing ? "Listing location" : "Saved location"} · {location}
          </p>
        )}
      {card && card !== location && (
        <details className="mt-1 text-foreground-soft">
          <summary className="focus-ring w-fit cursor-pointer text-foreground">
            Read the original listing card
          </summary>
          <p className="mt-1 whitespace-pre-line break-words">{card}</p>
        </details>
      )}
    </>
  );
}
