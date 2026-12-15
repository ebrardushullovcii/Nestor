import {
  atsProviderForUrl,
  probeEmployerDestinationHtml,
  probeStructuredAtsPosting,
  type EmployerDestinationHtmlPosting,
  type EmployerDestinationHtmlProbeResult,
  type StructuredAtsPostingProbeResult,
} from "@nestor/browser-agent/public-board-feed";
import {
  DiscoveryPageReadError,
  isWebPageUrl,
  type FoundJob,
  type ReadDiscoveryPostingPage,
  type ReadListingResult,
  type SourcePostingDate,
} from "@nestor/contracts";
import { isSpecificApplyUrl } from "@nestor/db/job-store";
import { normalizeJobIdentityUrl } from "@nestor/job-list-policy/identity";

/** Matches listing detail read concurrency while staying within HTTP host queue limits. */
const FOLLOW_APPLY_LINK_CONCURRENCY = 6;

const NON_SPECIFIC_QUERY_PARAMS = new Set([
  "campaign",
  "fbclid",
  "gclid",
  "ref",
  "ref_src",
  "referrer",
  "source",
  "trk",
]);

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "") || null;
  } catch {
    return null;
  }
}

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

const GENERIC_JOBS_INDEX_SEGMENTS = new Set([
  "all",
  "all-jobs",
  "all-roles",
  "apply",
  "application",
  "applications",
  "board",
  "career",
  "careers",
  "current-openings",
  "de",
  "en",
  "en-gb",
  "en-us",
  "eu",
  "fr",
  "hiring",
  "home",
  "index",
  "job",
  "job-board",
  "job-search",
  "jobs",
  "join",
  "join-us",
  "list",
  "open-positions",
  "open-roles",
  "openings",
  "opportunities",
  "positions",
  "postings",
  "roles",
  "search",
  "search-jobs",
  "uk",
  "us",
  "vacancies",
  "work",
]);

function isGenericJobsIndexUrl(url: string): boolean {
  if (!isSpecificApplyUrl(url)) return true;
  const parsed = URL.parse(url.trim());
  if (!parsed) return true;
  const hasSpecificParam =
    parsed.search.length > 1 &&
    [...parsed.searchParams.keys()].some((key) => {
      const lower = key.toLowerCase();
      return !NON_SPECIFIC_QUERY_PARAMS.has(lower) && !lower.startsWith("utm_");
    });
  if (hasSpecificParam) return false;
  const segments = parsed.pathname.toLowerCase().split("/").filter(Boolean);
  return (
    segments.length === 0 ||
    segments.every((segment) => GENERIC_JOBS_INDEX_SEGMENTS.has(segment))
  );
}

function mergeLinkedSourceDates(
  job: FoundJob,
  linked: {
    sourceKind: "employer_ats" | "employer_direct";
    sourceId: string;
    sourceLabel: string;
    postedAt: string | null;
  },
  observedPageUrl: string,
): SourcePostingDate[] | undefined {
  const entries: SourcePostingDate[] = [
    ...(job.facts?.sourcePostingDates ?? []),
  ];
  const hasValidMs = (value: string | null | undefined) =>
    Boolean(value && Number.isFinite(Date.parse(value)));
  if (hasValidMs(linked.postedAt)) {
    const iso = new Date(Date.parse(linked.postedAt!)).toISOString();
    if (
      !entries.some(
        (entry) =>
          entry.sourceKind === linked.sourceKind &&
          entry.url === observedPageUrl &&
          entry.postedAt === iso,
      )
    ) {
      entries.push({
        sourceKind: linked.sourceKind,
        sourceId: linked.sourceId,
        sourceLabel: linked.sourceLabel,
        url: observedPageUrl,
        postedAt: iso,
      });
    }
  }
  if (hasValidMs(job.postedAt)) {
    const iso = new Date(Date.parse(job.postedAt!)).toISOString();
    if (
      !entries.some(
        (entry) =>
          entry.sourceKind === "board" &&
          entry.url === job.url &&
          entry.postedAt === iso,
      )
    ) {
      entries.push({
        sourceKind: "board",
        sourceId: job.sourceId,
        sourceLabel: job.sourceLabel,
        url: job.url,
        postedAt: iso,
      });
    }
  }
  return entries.length > 0 ? entries : undefined;
}

/** Keep the destination's own identity and evidence separate from the
 * board's account. The fit reader can see disagreements between them. */
function withLinkedPosting(
  job: FoundJob,
  posting: Extract<StructuredAtsPostingProbeResult, { status: "found" }>["posting"],
): FoundJob {
  const observed =
    URL.parse(posting.observedUrl) ?? new URL(posting.requestedUrl);
  const observedPageUrl = observed.origin + observed.pathname;
  const jobLocations = posting.jobLocations ?? [];
  const locationDetails = posting.locationDetails.filter(
    (label) => !jobLocations.includes(label),
  );
  // The provider may publish the same vacancy on a custom domain. Only its
  // job-specific address is a listing alias. A common form or jobs homepage
  // still belongs in applyUrl and can represent multiple openings.
  const canonical = URL.parse(normalizeJobIdentityUrl(posting.canonicalUrl));
  const id = posting.sourceJobId;
  const alias =
    canonical &&
    id &&
    posting.canonicalUrl !== posting.requestedUrl &&
    posting.canonicalUrl !== job.url &&
    !job.alternateUrls?.includes(posting.canonicalUrl) &&
    (canonical.pathname.split("/").includes(id) ||
      [...canonical.searchParams.values()].includes(id));
  const employerPosting = {
    pageUrl: observedPageUrl,
    title: posting.title,
    jobLocations,
    ...(posting.company ? { company: posting.company } : {}),
    ...(posting.sourceJobId ? { sourceJobId: posting.sourceJobId } : {}),
    ...(locationDetails.length ? { locationDetails } : {}),
    ...(posting.workModes.length ? { workModes: posting.workModes } : {}),
    ...(posting.employmentType
      ? { employmentType: posting.employmentType }
      : {}),
    ...(posting.salaryText ? { salaryText: posting.salaryText } : {}),
    ...(posting.postedAt ? { postedAt: posting.postedAt } : {}),
    metadata: posting.metadata,
  };
  const sourcePostingDates = mergeLinkedSourceDates(
    job,
    {
      sourceKind: "employer_ats",
      sourceId: posting.provider,
      sourceLabel: posting.provider,
      postedAt: posting.postedAt,
    },
    observedPageUrl,
  );
  return {
    ...job,
    ...(alias
      ? { alternateUrls: [...(job.alternateUrls ?? []), posting.canonicalUrl] }
      : {}),
    // Employer ATS publication date beats board scrape/repost date while both
    // labeled dates stay preserved in `facts.sourcePostingDates`.
    postedAt: posting.postedAt ?? job.postedAt,
    description:
      posting.description && !job.description.includes(posting.description)
        ? `${job.description}\n\nLinked employer posting (${posting.title}):\n${posting.description}`
        : job.description,
    ...(posting.providerClosed && !job.hiddenReason?.startsWith("Closed:")
      ? {
          hiddenReason:
            "Closed: this vacancy is no longer accepting applications.",
          hideOwner: "closed_listing" as const,
        }
      : {}),
    facts: {
      ...job.facts,
      employerPosting,
      ...(sourcePostingDates ? { sourcePostingDates } : {}),
    },
  };
}

/**
 * Attach factual evidence read from an external non-API employer HTML page
 * beside the board's listing without overwriting the board's own fields.
 */
function withLinkedHtmlPosting(
  job: FoundJob,
  posting: EmployerDestinationHtmlPosting,
): FoundJob {
  const observed =
    URL.parse(posting.observedUrl) ?? new URL(posting.requestedUrl);
  const observedPageUrl = observed.origin + observed.pathname;
  const host = hostOf(observedPageUrl) ?? "employer_page";
  const employerPosting = {
    pageUrl: observedPageUrl,
    title: posting.title,
    jobLocations: posting.jobLocations,
    ...(posting.company ? { company: posting.company } : {}),
    ...(posting.locationDetails.length
      ? { locationDetails: posting.locationDetails }
      : {}),
    ...(posting.workModes.length ? { workModes: posting.workModes } : {}),
    ...(posting.employmentType
      ? { employmentType: posting.employmentType }
      : {}),
    ...(posting.salaryText ? { salaryText: posting.salaryText } : {}),
    ...(posting.postedAt ? { postedAt: posting.postedAt } : {}),
    ...(Object.keys(posting.metadata).length
      ? { metadata: posting.metadata }
      : {}),
  };
  const sourcePostingDates = mergeLinkedSourceDates(
    job,
    {
      sourceKind: "employer_direct",
      sourceId: host,
      sourceLabel: posting.company ?? host,
      postedAt: posting.postedAt,
    },
    observedPageUrl,
  );
  return {
    ...job,
    postedAt: posting.postedAt ?? job.postedAt,
    description:
      posting.description && !job.description.includes(posting.description)
        ? `${job.description}\n\nLinked employer posting (${posting.title}):\n${posting.description}`
        : job.description,
    facts: {
      ...job.facts,
      employerPosting,
      ...(sourcePostingDates ? { sourcePostingDates } : {}),
    },
  };
}

type LandingOutcome =
  | { finalUrl: string; notFoundStatus?: 404 | 410 }
  | null;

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
 * and when no public API exists, via a bounded plain-HTTP HTML/JSON-LD read of
 * the employer page so Fit sees employer-only location/travel requirements,
 * dates, 404/410 unavailability, and generic-careers redirects.
 */
export async function followBoardApplyLinks(
  result: ReadListingResult,
  readPage: ReadDiscoveryPostingPage,
  signal: AbortSignal | undefined,
): Promise<ReadListingResult> {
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
            normalizeJobIdentityUrl(landed) !==
              normalizeJobIdentityUrl(job.applyUrl),
        );
        const observedAt = new Date().toISOString();
        followed = {
          ...job,
          ...(promoteApplyUrl ? { applyUrl: landed! } : {}),
          facts: {
            ...job.facts,
            applyLinkFollowedUrl: host ? job.applyUrl : null,
            ...(!promoteApplyUrl && redirected && landed
              ? {
                  applyLinkRedirectEvidence: {
                    requestedUrl: job.applyUrl,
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
      const destination = followed.applyUrl;
      if (
        !destination ||
        !isWebPageUrl(destination) ||
        hostOf(destination) === board ||
        followed.alternateUrls?.includes(destination) ||
        !followed.facts?.fullListingRead ||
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
      if (probe.status === "unsupported") {
        const htmlProbe = await linkedHtml(
          destination,
          followed.title,
          followed.company,
        );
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
      }
      return followed;
    },
  );
  if (!newlyClosed.size) return { ...result, jobs };
  const closed = [...new Set([...(result.closed ?? []), ...newlyClosed])];
  return { ...result, jobs, closed };
}
