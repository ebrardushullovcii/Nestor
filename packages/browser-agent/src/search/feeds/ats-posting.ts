import {
  DiscoveryPageReadError,
  type ListingCard,
  type ListingSearchReader,
  type WorkMode,
} from "@nestor/contracts";
import {
  type Data,
  object,
  readFailure,
  PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
  type StructuredAtsPostingProbeResult,
  type StructuredAtsPosting,
} from "./feed-values";
import { boardOf } from "./ats-boards";
import { publicationDate } from "../shared/posting-dates";

/**
 * Probes one structured ATS posting over HTTP,
 * distinguishing confirmed employer 404/410 unavailability from transient
 * network/server errors and unsupported URLs.
 */
export async function probeAtsPostingDetail(
  input: ListingSearchReader,
  url: string,
  hints?: { companyHint?: string; singlePostingOnly?: boolean },
): Promise<StructuredAtsPostingProbeResult> {
  const board = boardOf(url);
  if (!board?.detail) return { status: "unsupported" };
  const detailUrl = board.adapter.detailUrl(board);
  let readingCatalog = false;
  try {
    const page = await input.readPage(detailUrl, {
      signal: input.signal,
    });
    if (board.adapter.identifiesByEndpoint && page.finalUrl !== detailUrl)
      throw new Error("The posting endpoint redirected to another page.");
    const parsed: unknown = JSON.parse(page.html);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        status: "error",
        provider: board.adapter.provider,
        requestedUrl: url,
        observedAt: new Date().toISOString(),
        detail: `Employer ATS (${board.adapter.provider}) returned a non-object payload.`,
      };
    }
    const facts = board.adapter.detail(
      parsed as Data,
      {
        url,
        ...(hints?.companyHint ? { companyHint: hints.companyHint } : {}),
      },
      board.detail,
    );
    if (!facts || "unlisted" in facts) {
      let observedUrl = page.finalUrl;
      let detail: string;
      if (facts) {
        detail = facts.unlisted;
      } else {
        if (!board.adapter.catalog || hints?.singlePostingOnly)
          throw new Error("The provider returned no posting record.");
        readingCatalog = true;
        const endpoint = board.adapter.listUrl(board);
        const list = await input.readPage(endpoint, {
          signal: input.signal,
          idleTimeoutMs: PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
        });
        if (list.finalUrl !== endpoint)
          throw new Error("The public catalog redirected to another page.");
        const { ids, total } = board.adapter.catalog(
          object(JSON.parse(list.html)),
        );
        if (ids.size !== total || ids.has(board.detail))
          throw new Error("The active catalog did not confirm removal.");
        observedUrl = list.finalUrl;
        detail = "The complete active catalog no longer lists this posting.";
      }
      return {
        status: "unavailable",
        evidence: {
          provider: board.adapter.provider,
          requestedUrl: url,
          observedUrl,
          observedAt: new Date().toISOString(),
          reason: "not_listed",
          detail,
        },
      };
    }
    if (!facts.title.trim() || (!facts.description.trim() && !facts.closed)) {
      return {
        status: "error",
        provider: board.adapter.provider,
        requestedUrl: url,
        observedAt: new Date().toISOString(),
        detail: `Employer ATS (${board.adapter.provider}) returned an incomplete posting payload.`,
      };
    }
    const workModes: WorkMode[] = [
      ...(facts.remote ? (["remote"] as const) : []),
      ...(facts.hybrid ? (["hybrid"] as const) : []),
      ...(facts.onsite ? (["onsite"] as const) : []),
    ];
    return {
      status: "found",
      posting: {
        provider: board.adapter.provider,
        requestedUrl: url,
        observedUrl: page.finalUrl,
        canonicalUrl: facts.canonicalUrl ?? url,
        applicationUrl: facts.applicationUrl ?? url,
        sourceJobId: facts.sourceJobId?.trim() || null,
        title: facts.title.trim(),
        company: facts.company.trim() || null,
        location: facts.location.trim(),
        locationDetails: facts.locationDetails,
        jobLocations: facts.jobLocations,
        metadata: facts.metadata ?? {},
        workModes,
        employmentType: facts.employmentType,
        department: facts.department,
        team: facts.team,
        salaryText: facts.salaryText,
        postedAt: publicationDate(facts.postedAt),
        description: facts.description.trim(),
        providerClosed: facts.closed,
      },
    };
  } catch (error) {
    input.signal?.throwIfAborted();
    const observedAt = new Date().toISOString();
    if (
      !readingCatalog &&
      error instanceof DiscoveryPageReadError &&
      (!board.adapter.identifiesByEndpoint ||
        !error.finalUrl ||
        error.finalUrl === detailUrl) &&
      (error.status === 404 || error.status === 410)
    ) {
      return {
        status: "unavailable",
        evidence: {
          provider: board.adapter.provider,
          requestedUrl: url,
          observedUrl: error.finalUrl ?? detailUrl,
          observedAt,
          reason: "http_not_found",
          status: error.status,
          detail: `Employer ATS (${board.adapter.provider}) returned HTTP ${error.status} for this posting at ${observedAt}.`,
        },
      };
    }
    return {
      status: "error",
      provider: board.adapter.provider,
      requestedUrl: url,
      observedAt,
      ...(error instanceof DiscoveryPageReadError
        ? { httpStatus: error.status }
        : {}),
      detail: `Employer ATS (${board.adapter.provider}) lookup failed (${readFailure(error)}).`,
    };
  }
}

/**
 * Fetches one structured ATS posting over HTTP.
 * Returns null cleanly on unsupported URLs, HTTP 404/errors, non-JSON HTML,
 * or incomplete payloads so callers can fall back to the browser.
 */
export async function readAtsPostingDetail(
  input: ListingSearchReader,
  url: string,
  hints?: { companyHint?: string },
): Promise<StructuredAtsPosting | null> {
  const probed = await probeAtsPostingDetail(input, url, hints);
  return probed.status === "found" ? probed.posting : null;
}

/** Only plausible cards need a full-body request. Provider facts avoid another model assessment. */
export async function readAtsListing(
  input: ListingSearchReader,
  card: ListingCard,
): Promise<ListingCard | null> {
  const detail = await readAtsPostingDetail(input, card.url, {
    ...(card.companyHint ? { companyHint: card.companyHint } : {}),
  });
  if (
    !detail ||
    !detail.title ||
    !detail.company ||
    !detail.description ||
    (!boardOf(card.url)?.adapter.identifiesByEndpoint &&
      !compatibleTitles(detail.title, card.title))
  )
    return null;
  const jobLocations = detail.jobLocations ?? [];
  const extraLocationDetails = detail.locationDetails.filter(
    (label) => !jobLocations.includes(label),
  );
  return {
    ...card,
    title: detail.title,
    listingText: [
      detail.title,
      detail.company,
      detail.location,
      detail.description,
    ]
      .filter(Boolean)
      .join("\n\n"),
    closed: detail.providerClosed,
    ...(detail.sourceJobId ? { sourceJobId: detail.sourceJobId } : {}),
    providerFacts: {
      company: detail.company,
      location: detail.location,
      workModes: detail.workModes,
      employmentType: detail.employmentType,
      salaryText: detail.salaryText,
      applyUrl: detail.applicationUrl ?? card.url,
      postedAt: detail.postedAt,
      facts: {
        atsProvider: detail.provider,
        employerPosting: {
          pageUrl: detail.canonicalUrl,
          title: detail.title,
          jobLocations,
          company: detail.company,
          ...(detail.sourceJobId ? { sourceJobId: detail.sourceJobId } : {}),
          ...(extraLocationDetails.length
            ? { locationDetails: extraLocationDetails }
            : {}),
          ...(detail.workModes.length ? { workModes: detail.workModes } : {}),
          ...(detail.employmentType
            ? { employmentType: detail.employmentType }
            : {}),
          ...(detail.salaryText ? { salaryText: detail.salaryText } : {}),
          ...(detail.postedAt ? { postedAt: detail.postedAt } : {}),
          ...(Object.keys(detail.metadata).length
            ? { metadata: detail.metadata }
            : {}),
        },
      },
    },
  };
}

function compatibleTitles(a: string, b: string): boolean {
  const words = (value: string) =>
    new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const left = words(a),
    right = words(b);
  return (
    left.size > 0 &&
    right.size > 0 &&
    ([...left].every((word) => right.has(word)) ||
      [...right].every((word) => left.has(word)))
  );
}
