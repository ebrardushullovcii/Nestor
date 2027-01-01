import type { PageWindowInput } from "../paging/page-window";
import {
  DiscoveryPageReadError,
  type ListingCard,
  type ListingSearchReader,
  type WorkMode,
} from "@nestor/contracts";

export type Data = Record<string, unknown>;

export const PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS = 30_000;

export type StructuredAtsPostingUnavailableReason =
  | "http_not_found"
  | "not_listed";

export interface StructuredAtsPostingUnavailableEvidence {
  provider: string;
  requestedUrl: string;
  observedUrl: string;
  observedAt: string;
  reason: StructuredAtsPostingUnavailableReason;
  status?: number;
  detail: string;
}

export type StructuredAtsPostingProbeResult =
  | { status: "found"; posting: StructuredAtsPosting }
  | { status: "unavailable"; evidence: StructuredAtsPostingUnavailableEvidence }
  | {
      status: "error";
      provider: string;
      requestedUrl: string;
      observedAt: string;
      httpStatus?: number;
      detail: string;
    }
  | { status: "unsupported" };

export interface StructuredAtsPosting {
  provider: string;
  /** Final URL of the response containing the employer's own posting data. */
  observedUrl: string;
  requestedUrl: string;
  canonicalUrl: string;
  applicationUrl: string | null;
  sourceJobId: string | null;
  title: string;
  company: string | null;
  /** Primary + all secondary/office/country locations surfaced verbatim. */
  location: string;
  /** Structured location/office/country breakdown verbatim from the ATS feed. */
  locationDetails: string[];
  /** The job's location fields, without office or address enrichment. */
  jobLocations?: string[];
  /** Additional structured ATS metadata fields (offices, workplaceType, state, custom metadata). */
  metadata: Record<string, unknown>;
  workModes: WorkMode[];
  employmentType: string | null;
  department: string | null;
  team: string | null;
  salaryText: string | null;
  postedAt: string | null;
  /** Complete plain-text description (body + sections/requirements/benefits/additional). */
  description: string;
  /** Provider-confirmed closed flag when the JSON explicitly marks the role unavailable. */
  providerClosed: boolean;
}

export const object = (value: unknown): Data =>
  value && typeof value === "object" ? (value as Data) : {};

export const string = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** These catalogs are read in one request. An advertised continuation
 * or a missing row means the response cannot establish absence. */
export function catalogMetadataIssue(
  data: Data,
  count: number,
): string | undefined {
  const meta = object(data.meta);
  for (const part of [
    data,
    data.meta,
    data.pagination,
    meta.pagination,
    data.links,
    meta.links,
    object(data.pagination).links,
    object(meta.pagination).links,
  ]) {
    if (part == null) continue;
    if (typeof part !== "object" || Array.isArray(part))
      return "The provider returned malformed catalog metadata.";
    const page = object(part);
    if (
      page.error ||
      (Array.isArray(page.errors) ? page.errors.length : page.errors) ||
      page.success === false
    )
      return "The provider returned an error in its catalog.";
    if (
      page.next ||
      page.nextCursor ||
      page.next_cursor ||
      page.nextPageToken ||
      page.next_page_token ||
      page.next_page ||
      page.nextPage ||
      page.next_page_url ||
      page.nextPageUrl ||
      page.has_more ||
      page.hasMore ||
      page.hasNextPage ||
      page.has_next_page ||
      page.prev ||
      page.previous ||
      page.prev_page_url ||
      page.previousPage ||
      page.offset ||
      [page.current_page, page.currentPage, page.page].some(
        (n) => n !== undefined && n !== 1,
      ) ||
      [
        page.total_pages,
        page.totalPages,
        page.last_page,
        page.lastPage,
        page.pageCount,
        page.pages,
        page.page_count,
      ].some((n) => n !== undefined && n !== 1 && !(n === 0 && !count)) ||
      [page.total, page.total_count, page.totalCount, page.total_entries].some(
        (n) => n !== undefined && n !== count,
      )
    )
      return "The provider returned only part of its catalog.";
  }
  return undefined;
}

/** One public list to read. */
export interface PublicListInput extends ListingSearchReader, PageWindowInput {
  source: { id: string; label: string; url: string };
  onPage?: (cards: ListingCard[]) => Promise<void> | void;
}

/** What a failed read answered, in words a person and the model can act on. */
export function readFailure(error: unknown): string {
  if (error instanceof DiscoveryPageReadError)
    return error.rateLimited
      ? `HTTP ${error.status}: the site asked us to slow down${error.retryAfterMs ? ` and wait ${Math.ceil(error.retryAfterMs / 1000)} s` : ""}`
      : `HTTP ${error.status}`;
  return error instanceof Error && error.message
    ? error.message.replace(/\.+$/u, "")
    : "unreadable";
}
