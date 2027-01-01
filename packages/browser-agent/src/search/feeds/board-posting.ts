import {
  DiscoveryPageReadError,
  type ListingSearchReader,
} from "@nestor/contracts";
import {
  readEmployerDestinationHtml,
  type EmployerDestinationHtmlHints,
  type EmployerDestinationHtmlProbeResult,
} from "./employer-destination-html";
import { postingUrlKey } from "../shared/known-postings";
import {
  readFailure,
  type StructuredAtsPosting,
  type StructuredAtsPostingProbeResult,
} from "./feed-values";
import { probeAtsPostingDetail } from "./ats-posting";
import { feedRowUrl } from "./board-rule";
import {
  matchPublicPosting,
  type MatchedPosting,
  hasStructuredAtsPostingAdapter,
  atsProviderForUrl,
} from "./public-boards";
import {
  extractCustomMetadata,
  feedWorkModes,
  feedSalary,
  extractPostingBody,
  extractStablePublishDate,
  isProviderBrandName,
} from "./posting-fields";
import { readBoardListCached } from "./board-list";
import { object, string } from "./feed-values";
import { extractPostingLocations } from "./posting-locations";

/** The row of a whole board's list that is this posting. */
function findOnBoard(
  url: string,
  rows: readonly unknown[],
  matched: MatchedPosting,
) {
  const requestedKey = postingUrlKey(url);
  const baseKey = postingUrlKey(
    url.replace(/\/(?:application|c\/new)\/?$/iu, ""),
  );
  let missingIdentity = false;
  const found: unknown = (rows as unknown[]).find((entry) => {
    const row = object(entry);
    if (matched.adapter.postingSlugs) {
      const slugs = matched.adapter.postingSlugs(row, matched.board);
      if (!slugs.length) missingIdentity = true;
      return slugs.includes(matched.postingId);
    }
    const rowId =
      typeof row.id === "string" || typeof row.id === "number"
        ? String(row.id)
        : "";
    if (rowId && rowId === matched.postingId) return true;
    const slug = string(row.slug) || string(row.friendly_id);
    if (slug && slug === matched.postingId) return true;
    const jobUrl =
      string(row.jobUrl) || string(row.careers_url) || string(row.url);
    const applyUrl = string(row.applyUrl) || string(row.careers_apply_url);
    return (
      (jobUrl &&
        (postingUrlKey(jobUrl) === requestedKey ||
          postingUrlKey(jobUrl) === baseKey)) ||
      (applyUrl && postingUrlKey(applyUrl) === requestedKey)
    );
  });
  if (!found && missingIdentity)
    throw new Error(
      "The catalog did not identify every posting by its public slug.",
    );
  return found;
}

/** The facts of a posting the feed returned in full. */
function postingFacts(
  matched: MatchedPosting,
  job: Record<string, unknown>,
  asked: { url: string; observedUrl: string; companyHint: string | undefined },
  title: string,
  description: string,
): StructuredAtsPosting {
  const { url, observedUrl } = asked;
  const categories = object(job.categories);
  const { jobLocations, locationDetails, locationHint, offices } =
    extractPostingLocations(job);
  const rawCanonical = feedRowUrl(job);
  const canonicalUrl =
    rawCanonical && /^https?:/u.test(rawCanonical) ? rawCanonical : url;
  const rawApply =
    string(job.applyUrl) || string(job.careers_apply_url) || rawCanonical;
  const applicationUrl =
    rawApply && /^https?:/u.test(rawApply) ? rawApply : url;
  const rawCompany =
    string(job.company_name) ||
    string(object(job.company).name) ||
    asked.companyHint ||
    "";
  const company =
    rawCompany.trim() &&
    (matched.adapter.xml || !isProviderBrandName(rawCompany))
      ? rawCompany.trim()
      : null;
  const department =
    string(job.department) ||
    string(categories.department) ||
    (Array.isArray(job.departments)
      ? job.departments
          .map((entry) => string(object(entry).name).trim())
          .filter(Boolean)
          .join(", ")
      : "") ||
    null;
  const team = string(job.team) || string(categories.team) || null;
  const employmentType =
    string(job.employmentType) ||
    string(job.employment_type_text) ||
    string(job.employment_type) ||
    string(job.employment_type_code) ||
    string(object(job.type).name) ||
    string(categories.commitment) ||
    null;
  const sourceJobId =
    typeof job.id === "string" || typeof job.id === "number"
      ? String(job.id)
      : matched.postingId;

  return {
    provider: matched.adapter.provider,
    requestedUrl: url,
    observedUrl,
    canonicalUrl,
    applicationUrl,
    sourceJobId,
    title,
    company,
    location: locationHint,
    locationDetails,
    jobLocations,
    metadata: extractCustomMetadata(job, offices),
    workModes: feedWorkModes(job),
    employmentType,
    department,
    team,
    salaryText: feedSalary(job),
    postedAt: extractStablePublishDate(job),
    description,
    providerClosed: false,
  };
}

/**
 * Probes one live posting from a public structured ATS feed, returning evidence
 * distinguishing confirmed employer 404/410 or active-board absence from
 * transient network/server errors and unsupported custom domains.
 */
export async function probeStructuredAtsPosting(
  input: ListingSearchReader,
  url: string,
  hints?: { companyHint?: string; singlePostingOnly?: boolean },
): Promise<StructuredAtsPostingProbeResult> {
  const atsProbe = await probeAtsPostingDetail(input, url, hints);
  if (atsProbe.status !== "unsupported") return atsProbe;

  const matched = matchPublicPosting(url);
  if (!matched) return { status: "unsupported" };

  try {
    let rawPosting: unknown;
    let observedUrl: string;
    if (matched.boardMode === "board_list") {
      // Discovery can supplement a board read with one linked vacancy
      // without downloading another employer's entire inventory.
      if (hints?.singlePostingOnly) return { status: "unsupported" };
      const { payload, finalUrl, catalogIssue } = await readBoardListCached(
        input,
        matched.apiUrl,
        matched.adapter,
      );
      if (catalogIssue) throw new Error(catalogIssue);
      observedUrl = finalUrl;
      const rows = matched.adapter.items
        ? object(payload)[matched.adapter.items]
        : payload;
      if (!Array.isArray(rows)) {
        return {
          status: "error",
          provider: matched.adapter.provider,
          requestedUrl: url,
          observedAt: new Date().toISOString(),
          detail: `Employer ATS (${matched.adapter.provider}) board list did not return an array.`,
        };
      }
      const found = findOnBoard(url, rows, matched);
      const rowStatus = found ? string(object(found).status).toLowerCase() : "";
      if (
        !found ||
        object(found).isListed === false ||
        (rowStatus && rowStatus !== "published")
      ) {
        const observedAt = new Date().toISOString();
        return {
          status: "unavailable",
          evidence: {
            provider: matched.adapter.provider,
            requestedUrl: url,
            observedUrl: finalUrl,
            observedAt,
            reason: "not_listed",
            detail: !found
              ? `Employer ATS (${matched.adapter.provider}) active board list loaded at ${observedAt} and no longer lists this posting.`
              : `Employer ATS (${matched.adapter.provider}) marked this posting unlisted/unpublished at ${observedAt}.`,
          },
        };
      }
      rawPosting = found;
    } else {
      const page = await input.readPage(matched.apiUrl, {
        signal: input.signal,
      });
      observedUrl = page.finalUrl;
      rawPosting = JSON.parse(page.html);
    }

    if (
      !rawPosting ||
      typeof rawPosting !== "object" ||
      Array.isArray(rawPosting)
    ) {
      return {
        status: "error",
        provider: matched.adapter.provider,
        requestedUrl: url,
        observedAt: new Date().toISOString(),
        detail: `Employer ATS (${matched.adapter.provider}) returned a non-object posting payload.`,
      };
    }
    const job = rawPosting as Record<string, unknown>;
    const title = (
      string(job.title) ||
      string(job.text) ||
      string(job.name)
    ).trim();
    const description = extractPostingBody(job).trim();
    if (!title || !description) {
      return {
        status: "error",
        provider: matched.adapter.provider,
        requestedUrl: url,
        observedAt: new Date().toISOString(),
        detail: `Employer ATS (${matched.adapter.provider}) returned an incomplete posting payload.`,
      };
    }
    return {
      status: "found",
      posting: postingFacts(
        matched,
        job,
        { url, observedUrl, companyHint: hints?.companyHint },
        title,
        description,
      ),
    };
  } catch (error) {
    input.signal?.throwIfAborted();
    const observedAt = new Date().toISOString();
    if (
      // Only a response to an individual lookup can establish its HTTP status.
      matched.boardMode === "single" &&
      error instanceof DiscoveryPageReadError &&
      (error.status === 404 || error.status === 410)
    ) {
      return {
        status: "unavailable",
        evidence: {
          provider: matched.adapter.provider,
          requestedUrl: url,
          observedUrl: error.finalUrl ?? matched.apiUrl,
          observedAt,
          reason: "http_not_found",
          status: error.status,
          detail: `Employer ATS (${matched.adapter.provider}) returned HTTP ${error.status} for this posting at ${observedAt}.`,
        },
      };
    }
    return {
      status: "error",
      provider: matched.adapter.provider,
      requestedUrl: url,
      observedAt,
      ...(error instanceof DiscoveryPageReadError
        ? { httpStatus: error.status }
        : {}),
      detail: `Employer ATS (${matched.adapter.provider}) lookup failed (${readFailure(error)}).`,
    };
  }
}

/**
 * Fetches one live posting from a public structured ATS feed.
 *
 * Returns null cleanly on unsupported hosts, HTTP 404/410/errors, HTML or
 * malformed feeds, unlisted/absent board-list items, or incomplete descriptions
 * so pre-resume vetting can fall back seamlessly to the browser reader.
 */
export async function readStructuredAtsPosting(
  input: ListingSearchReader,
  url: string,
  hints?: { companyHint?: string; singlePostingOnly?: boolean },
): Promise<StructuredAtsPosting | null> {
  const probed = await probeStructuredAtsPosting(input, url, hints);
  return probed.status === "found" ? probed.posting : null;
}

/**
 * Probes an external non-API employer destination URL via plain HTTP and
 * extracts factual employer-page text, JSON-LD JobPosting metadata, HTTP
 * 404/410 unavailability, or generic careers-index redirects.
 */
export function probeEmployerDestinationHtml(
  input: ListingSearchReader,
  url: string,
  hints?: EmployerDestinationHtmlHints,
): Promise<EmployerDestinationHtmlProbeResult> {
  return readEmployerDestinationHtml(
    input,
    url,
    {
      atsProviderForUrl,
      hasStructuredAtsPostingAdapter,
      isProviderBrandName,
      probeStructuredAtsPosting,
    },
    hints,
  );
}
