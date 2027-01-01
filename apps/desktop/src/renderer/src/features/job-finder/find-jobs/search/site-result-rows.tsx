import type { JobSearchSourceState } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Link } from "react-router-dom";
import { SiteIcon } from "../../job-sites/site-list/site-icon";
import { plural } from "../../lists";
import {
  describeFailure,
  TECHNICAL_DETAILS_LABEL,
} from "../../shared/notices/describe-failure";
import { sourceReviewHref } from "../../shared/navigation/job-finder-route-hrefs";
import { siteDisplayName } from "./site-display-name";
import type {
  useSiteResultPages,
  useSiteResultsPopup,
} from "./use-site-results";

const LABELS: Record<JobSearchSourceState["state"], string> = {
  waiting: "Waiting",
  searching: "Working",
  done: "Done",
  failed: "Could not read",
  needs_you: "Needs you",
  // The person pressed Stop.
  stopped: "Stopped",
  // Collection or individual posting reads left work for Keep reading.
  partial: "More to read",
};
function failureReason(message: string | null): string {
  if (/\btimed? out\b|\btimeout\b|\btook too long\b/iu.test(message ?? ""))
    return "This site took too long to respond.";
  if (/\bHTTP 404\b|\bpage not found\b/iu.test(message ?? ""))
    return "The page was not found.";
  if (/\bHTTP 410\b/iu.test(message ?? ""))
    return "This page is no longer available.";
  if (/\bHTTP [45]\d{2}\b/iu.test(message ?? ""))
    return "The site returned an error.";
  if (
    /ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ECONNREFUSED|ENOTFOUND/iu.test(
      message ?? "",
    )
  )
    return "This site could not be reached.";
  if (message?.includes("title or hiring employer could not be read"))
    return "The vacancy title or hiring employer could not be identified on this page.";
  return describeFailure(message, {
    unknownSentence: "This site could not be read completely.",
  }).sentence;
}

interface PostingReads {
  fullReads?: number | null | undefined;
  partialReads?: number | null | undefined;
  failedReads?: number;
}

function postingReads(source: PostingReads): string[] {
  return [
    ...(source.fullReads == null
      ? []
      : [`${plural(source.fullReads, "full posting")} read`]),
    ...(source.partialReads
      ? [`${plural(source.partialReads, "posting")} read in part`]
      : []),
    ...(source.failedReads
      ? [`${plural(source.failedReads, "page")} couldn’t be read`]
      : []),
  ];
}

/**
 * Explicit read-vs-kept summary for one searched site row so scanning many
 * listings with zero matching jobs clearly shows what was read vs kept.
 */
function describeSiteSummaryCounts(
  source: PostingReads & {
    cards: number;
    added: number;
    seen?: number;
    merged?: number | null | undefined;
    related?: number;
    hidden?: number;
  },
): string {
  const merged = source.merged ?? 0;
  const related = source.related ?? 0;
  const showPostingReads =
    source.failedReads ||
    source.partialReads ||
    (source.fullReads != null && source.fullReads !== source.cards);
  return [
    ...(showPostingReads
      ? [`${plural(source.cards, "listing")} found`, ...postingReads(source)]
      : [`${plural(source.cards, "listing")} read`]),
    ...(source.added > 0 ? [`${plural(source.added, "new job")} kept`] : []),
    ...(merged > 0 ? [`${merged.toLocaleString()} matching updated`] : []),
    ...(source.added === 0 && merged === 0
      ? [
          related > 0
            ? plural(related, "related listing")
            : source.seen
              ? `${source.seen.toLocaleString()} seen before`
              : "0 matching kept",
        ]
      : []),
    ...(source.hidden
      ? [`${source.hidden.toLocaleString()} hidden for you`]
      : []),
  ].join(" · ");
}

/**
 * What a site's listings came to, in plain words: new ones that match your
 * search, ones that don't, ones found before, and pages it couldn't read.
 */
function describeCounts(source: {
  related: number;
  unrelated: number;
  seen: number;
  failedReads: number;
  fullReads?: number | null | undefined;
  partialReads?: number | null | undefined;
}): string {
  return [
    `${source.related.toLocaleString()} ${source.related === 1 ? "match" : "matches"} for your search`,
    `${source.unrelated.toLocaleString()} not a match`,
    `${source.seen.toLocaleString()} found before`,
    ...postingReads(source),
  ].join(" · ");
}

export function renderSiteResultRows(input: {
  popup: ReturnType<typeof useSiteResultsPopup>;
  results: ReturnType<typeof useSiteResultPages>;
}) {
  const { setPlacement } = input.popup;
  const { page, more } = input.results;
  return (
    <>
      {/* Divider rows, as Activity lists its work: one hairline
              between sites, no card per site. */}
      <ul className="grid min-w-0 list-none divide-y divide-(--surface-panel-border) p-0">
        {page.rows.map((source) => (
          <li
            key={source.sourceId}
            className="min-w-0 px-2 py-2"
            data-site-result
          >
            <Disclosure
              className="w-full"
              defaultOpen={
                source.state === "failed" || source.state === "needs_you"
              }
              summary={
                <>
                  <SiteIcon className="mt-0.5" url={source.url} />
                  <span className="min-w-0 whitespace-normal">
                    <strong className="text-foreground [overflow-wrap:anywhere]">
                      {siteDisplayName(source.label, source.url)}
                    </strong>{" "}
                    · {LABELS[source.state]} ·{" "}
                    {describeSiteSummaryCounts(source)}
                  </span>
                </>
              }
              summaryClassName="h-auto min-h-8 w-full items-start py-1 text-left [&>svg:first-child]:mt-0.5"
              contentClassName="px-2 pb-2 pt-1"
            >
              <p className="break-all text-xs text-foreground-muted">
                {source.url}
              </p>
              <p className="mt-1">{describeCounts(source)}</p>
              <Link
                className="mt-1 inline-block rounded-(--radius-small) font-medium text-(--link) hover:underline focus-ring"
                to={sourceReviewHref([
                  {
                    id: source.sourceId,
                    label: siteDisplayName(source.label, source.url),
                  },
                ])}
                onClick={() => setPlacement(null)}
              >
                Review saved jobs in Found · All dates
              </Link>
              {source.state === "failed" ? (
                <p className="mt-1">{failureReason(source.message)}</p>
              ) : source.message ? (
                <p className="mt-1 whitespace-pre-wrap">{source.message}</p>
              ) : source.state === "waiting" ? (
                <p className="mt-1">Queued to read this site.</p>
              ) : source.state === "searching" ? (
                <p className="mt-1">
                  This site's search is still in progress. No waiting reason has
                  been reported.
                </p>
              ) : null}
              {["partial", "failed", "stopped"].includes(source.state) ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span>
                    {source.state === "partial"
                      ? "This site's coverage is unfinished — unseen listings may remain."
                      : "Saved results are kept. Continue this site's unfinished work."}
                  </span>
                  {Number.isSafeInteger(Number(source.sourceId)) &&
                  Number(source.sourceId) > 0 ? (
                    <Button
                      size="toolbar"
                      variant="ghost"
                      disabled={
                        more.pending &&
                        more.pendingTarget !== Number(source.sourceId)
                      }
                      pending={more.pendingTarget === Number(source.sourceId)}
                      onClick={() => more.keepReading(Number(source.sourceId))}
                    >
                      {source.state === "partial"
                        ? "Keep reading"
                        : "Continue site"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {source.state === "failed" && source.message ? (
                <Disclosure
                  className="mt-2 text-xs text-foreground-muted"
                  summary={TECHNICAL_DETAILS_LABEL}
                >
                  <p className="whitespace-pre-wrap break-words">
                    {source.message}
                  </p>
                </Disclosure>
              ) : null}
            </Disclosure>
          </li>
        ))}
      </ul>
    </>
  );
}
