import {
  atsProviderForUrl,
  probeEmployerDestinationHtml,
  probeStructuredAtsPosting,
  type EmployerDestinationHtmlProbeResult,
  type StructuredAtsPostingProbeResult,
} from "@nestor/browser-agent/public-board-feed";
import {
  DiscoveryPageReadError,
  isWebPageUrl,
  type FoundJob,
  type ReadDiscoveryPostingPage,
  type ReadListingResult,
} from "@nestor/contracts";
import { hostOf, isGenericJobsIndexUrl } from "./apply-link-address";
import {
  withLinkedPosting,
  withLinkedHtmlPosting,
} from "../known-postings/linked-employer-posting";
import { normalizeJobIdentityUrl } from "@nestor/job-list-policy/identity";

/** Matches listing detail read concurrency while staying within HTTP host queue limits. */
const FOLLOW_APPLY_LINK_CONCURRENCY = 6;

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const output = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        output[index] = await task(items[index]!, index);
      }
    }),
  );
  return output;
}

type LandingOutcome = { finalUrl: string; notFoundStatus?: 404 | 410 } | null;

/**
 * A board often gives its own address as a listing's apply link, one that
 * redirects to the employer's form (Working Nomads' /job/go/…, arbeitnow's
 * …/apply). Each such link is followed once, through the reader's per-host
 * pacing, and when it lands on a specific employer form that destination is
 * stored as the apply link so the employer's form ties one posting together
 * across boards. A redirect to a generic jobs index or non-posting page keeps
 * the original posting applyUrl intact and records the landed URL as redirect
 * evidence so closure signals are never hidden. An answered lookup records
 * which link was followed. A failed lookup leaves that link due for a later
 * search.
 *
 * For screened listings with an external employer destination URL, this also
 * enriches factual employer evidence: first via structured ATS public APIs,
 * and when the API cannot supply the posting, via an HTML/JSON-LD read of
 * the employer page so Fit sees employer-only location/travel requirements,
 * dates, 404/410 unavailability, and generic-careers redirects.
 */
export async function followBoardApplyLinks(
  result: ReadListingResult,
  readPage: ReadDiscoveryPostingPage,
  signal: AbortSignal | undefined,
): Promise<ReadListingResult> {
  const { land, linked, linkedHtml } = createApplyLinkProbes(readPage, signal);
  const newlyClosed = new Set<string>();
  const jobs = await mapConcurrent(
    result.jobs,
    FOLLOW_APPLY_LINK_CONCURRENCY,
    async (job): Promise<FoundJob> => {
      signal?.throwIfAborted();
      const board = hostOf(job.url);
      if (!job.applyUrl || job.applyUrl === job.url || !board) return job;
      let followed = job;
      if (hostOf(job.applyUrl) === board) {
        const landing = await land(job.applyUrl, board);
        followed = recordApplyLinkLanding(job, job.applyUrl, board, landing);
      }
      const destination = followed.applyUrl;
      if (
        !destination ||
        !isWebPageUrl(destination) ||
        hostOf(destination) === board ||
        Boolean(followed.hiddenReason) ||
        Boolean(followed.facts?.employerPosting) ||
        Boolean(followed.facts?.atsAvailabilityEvidence) ||
        isGenericJobsIndexUrl(destination)
      )
        return followed;
      const probe = await linked(destination);
      if (probe.status === "found") {
        if (probe.posting.providerClosed) {
          newlyClosed.add(followed.url);
        }
        return withLinkedPosting(followed, probe.posting);
      }
      if (probe.status === "unavailable") {
        return {
          ...followed,
          facts: {
            ...followed.facts,
            atsAvailabilityEvidence: probe.evidence,
          },
        };
      }
      if (probe.status === "unsupported" || probe.status === "error") {
        const htmlProbe = await linkedHtml(
          destination,
          followed.title,
          followed.company,
        );
        return recordEmployerHtmlProbe(
          followed,
          destination,
          htmlProbe,
          newlyClosed,
        );
      }
      return followed;
    },
  );
  if (!newlyClosed.size) return { ...result, jobs };
  const closed = [...new Set([...(result.closed ?? []), ...newlyClosed])];
  return { ...result, jobs, closed };
}

function createApplyLinkProbes(
  readPage: ReadDiscoveryPostingPage,
  signal: AbortSignal | undefined,
) {
  const landings = new Map<string, Promise<LandingOutcome>>();
  const land = (url: string, board: string) => {
    let landing = landings.get(url);
    if (!landing) {
      landing = readPage(url, { signal, landingOnly: true }).then(
        (page): LandingOutcome => ({ finalUrl: page.finalUrl }),
        (error: unknown): LandingOutcome => {
          signal?.throwIfAborted();
          if (
            error instanceof DiscoveryPageReadError &&
            (error.status === 404 || error.status === 410) &&
            error.finalUrl
          ) {
            const landedHost = hostOf(error.finalUrl);
            if (landedHost && landedHost !== board) {
              return { finalUrl: error.finalUrl, notFoundStatus: error.status };
            }
          }
          // Not answered: the next search follows it again.
          return null;
        },
      );
      landings.set(url, landing);
    }
    return landing;
  };
  const probes = new Map<string, Promise<StructuredAtsPostingProbeResult>>();
  const linked = (url: string) => {
    let probe = probes.get(url);
    if (!probe) {
      probe = probeStructuredAtsPosting(
        { readPage, ...(signal ? { signal } : {}) },
        url,
        { singlePostingOnly: true },
      );
      probes.set(url, probe);
    }
    return probe;
  };
  const htmlProbes = new Map<
    string,
    Promise<EmployerDestinationHtmlProbeResult>
  >();
  const linkedHtml = (
    url: string,
    expectedTitle: string,
    companyHint: string,
  ) => {
    let probe = htmlProbes.get(url);
    if (!probe) {
      probe = probeEmployerDestinationHtml(
        { readPage, ...(signal ? { signal } : {}) },
        url,
        {
          expectedTitle,
          companyHint,
          isGenericUrl: isGenericJobsIndexUrl,
        },
      );
      htmlProbes.set(url, probe);
    }
    return probe;
  };
  return { land, linked, linkedHtml };
}

function recordApplyLinkLanding(
  job: FoundJob,
  applyUrl: string,
  board: string,
  landing: LandingOutcome,
): FoundJob {
  const landed = landing?.finalUrl ?? null;
  const host = landed && hostOf(landed);
  const landedIsSpecificPosting = Boolean(
    landed && !isGenericJobsIndexUrl(landed),
  );
  const promoteApplyUrl = Boolean(
    landed && host && host !== board && landedIsSpecificPosting,
  );
  const redirected = Boolean(
    landed &&
    normalizeJobIdentityUrl(landed) !== normalizeJobIdentityUrl(applyUrl),
  );
  const observedAt = new Date().toISOString();
  return {
    ...job,
    ...(promoteApplyUrl ? { applyUrl: landed! } : {}),
    facts: {
      ...job.facts,
      applyLinkFollowedUrl: host ? applyUrl : null,
      ...(!promoteApplyUrl && redirected && landed
        ? {
            applyLinkRedirectEvidence: {
              requestedUrl: applyUrl,
              landedUrl: landed,
              observedAt,
              differentHost: Boolean(host && host !== board),
              genericOrNonPosting: !landedIsSpecificPosting,
            },
          }
        : {}),
      ...(landing?.notFoundStatus && landed
        ? {
            atsAvailabilityEvidence: {
              provider: atsProviderForUrl(landed) ?? "employer_page",
              requestedUrl: landed,
              observedUrl: landed,
              observedAt,
              reason: "http_not_found" as const,
              status: landing.notFoundStatus,
              detail: `Employer destination page returned HTTP ${landing.notFoundStatus} at ${observedAt}.`,
            },
          }
        : {}),
    },
  };
}

function recordEmployerHtmlProbe(
  followed: FoundJob,
  destination: string,
  htmlProbe: EmployerDestinationHtmlProbeResult,
  newlyClosed: Set<string>,
): FoundJob {
  if (htmlProbe.status === "structured_found") {
    if (htmlProbe.posting.providerClosed) {
      newlyClosed.add(followed.url);
    }
    return withLinkedPosting(followed, htmlProbe.posting);
  }
  if (htmlProbe.status === "found") {
    return withLinkedHtmlPosting(followed, htmlProbe.posting);
  }
  if (htmlProbe.status === "unavailable") {
    return {
      ...followed,
      facts: {
        ...followed.facts,
        atsAvailabilityEvidence: htmlProbe.evidence,
      },
    };
  }
  if (htmlProbe.status === "redirected_generic") {
    const landedHost = hostOf(htmlProbe.landedUrl);
    const destHost = hostOf(destination);
    return {
      ...followed,
      facts: {
        ...followed.facts,
        applyLinkRedirectEvidence: {
          requestedUrl: destination,
          landedUrl: htmlProbe.landedUrl,
          observedAt: htmlProbe.observedAt,
          differentHost: Boolean(
            landedHost && destHost && landedHost !== destHost,
          ),
          genericOrNonPosting: true,
        },
      },
    };
  }
  return followed;
}
