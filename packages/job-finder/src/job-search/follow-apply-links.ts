import { readStructuredAtsPosting } from "@nestor/browser-agent/public-board-feed";
import type {
  FoundJob,
  ReadDiscoveryPostingPage,
  ReadListingResult,
} from "@nestor/contracts";
import { normalizeJobIdentityUrl } from "@nestor/job-list-policy/identity";

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return null;
  }
}

/** Keep the destination's own identity and evidence separate from the
 * board's account. The fit reader can see disagreements between them. */
function withLinkedPosting(
  job: FoundJob,
  posting: Awaited<ReturnType<typeof readStructuredAtsPosting>>,
): FoundJob {
  if (!posting) return job;
  const observed =
    URL.parse(posting.observedUrl) ?? new URL(posting.requestedUrl);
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
    pageUrl: observed.origin + observed.pathname,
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
  return {
    ...job,
    ...(alias
      ? { alternateUrls: [...(job.alternateUrls ?? []), posting.canonicalUrl] }
      : {}),
    postedAt: job.postedAt ?? posting.postedAt,
    description:
      posting.description && !job.description.includes(posting.description)
        ? `${job.description}\n\nLinked employer posting (${posting.title}):\n${posting.description}`
        : job.description,
    facts: { ...job.facts, employerPosting },
  };
}

/**
 * A board often gives its own address as a listing's apply link, one that
 * redirects to the employer's form (Working Nomads' /job/go/…, arbeitnow's
 * …/apply). Each such link is followed once, through the reader's per-host
 * pacing, and the employer page it lands on is stored as the apply link, so
 * the employer's form ties one posting together across boards. A link that
 * stays on the board is kept as it was. An answered lookup records which
 * link was followed. A failed lookup leaves that link due for a later search.
 */
export async function followBoardApplyLinks(
  result: ReadListingResult,
  readPage: ReadDiscoveryPostingPage,
  signal: AbortSignal | undefined,
): Promise<ReadListingResult> {
  const landings = new Map<string, Promise<string | null>>();
  const land = (url: string) => {
    let landing = landings.get(url);
    if (!landing) {
      landing = readPage(url, { signal, landingOnly: true }).then(
        (page) => page.finalUrl,
        () => {
          signal?.throwIfAborted();
          // Not answered: the next search follows it again.
          return null;
        },
      );
      landings.set(url, landing);
    }
    return landing;
  };
  const postings = new Map<
    string,
    ReturnType<typeof readStructuredAtsPosting>
  >();
  const linked = (url: string) => {
    let posting = postings.get(url);
    if (!posting) {
      posting = readStructuredAtsPosting(
        { readPage, ...(signal ? { signal } : {}) },
        url,
        { singlePostingOnly: true },
      );
      postings.set(url, posting);
    }
    return posting;
  };
  const jobs = await Promise.all(
    result.jobs.map(async (job): Promise<FoundJob> => {
      const board = hostOf(job.url);
      if (!job.applyUrl || job.applyUrl === job.url || !board) return job;
      let followed = job;
      if (hostOf(job.applyUrl) === board) {
        const landed = await land(job.applyUrl);
        const host = landed && hostOf(landed);
        followed = {
          ...job,
          ...(landed && host && host !== board ? { applyUrl: landed } : {}),
          facts: {
            ...job.facts,
            applyLinkFollowedUrl: host ? job.applyUrl : null,
          },
        };
      }
      const destination = followed.applyUrl;
      if (
        !destination ||
        hostOf(destination) === board ||
        followed.alternateUrls?.includes(destination) ||
        !followed.facts?.fullListingRead ||
        followed.hiddenReason?.startsWith("Closed:")
      )
        return followed;
      return withLinkedPosting(followed, await linked(destination));
    }),
  );
  return { ...result, jobs };
}
