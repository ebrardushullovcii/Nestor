import type {
  EmployerDestinationHtmlPosting,
  StructuredAtsPostingProbeResult,
} from "@nestor/browser-agent/public-board-feed";
import type { FoundJob, SourcePostingDate } from "@nestor/contracts";
import { normalizeJobIdentityUrl } from "@nestor/job-list-policy/identity";
import { hostOf } from "../posting-reads/apply-link-address";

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
export function withLinkedPosting(
  job: FoundJob,
  posting: Extract<
    StructuredAtsPostingProbeResult,
    { status: "found" }
  >["posting"],
): FoundJob {
  const observed =
    URL.parse(posting.observedUrl) ?? new URL(posting.requestedUrl);
  const observedPageUrl = observed.origin + observed.pathname;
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
  const employerPosting = describeLinkedEmployerPosting(
    posting,
    observedPageUrl,
  );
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
export function withLinkedHtmlPosting(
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

function describeLinkedEmployerPosting(
  posting: Extract<
    StructuredAtsPostingProbeResult,
    { status: "found" }
  >["posting"],
  observedPageUrl: string,
) {
  const jobLocations = posting.jobLocations ?? [];
  const locationDetails = posting.locationDetails.filter(
    (label) => !jobLocations.includes(label),
  );
  return {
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
}
