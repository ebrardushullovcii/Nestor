import {
  DiscoveryPageReadError,
  type ListingSearchReader,
  type WorkMode,
} from "@nestor/contracts";
import { blockedByCheck } from "../shared/bot-check";
import { listingSignInRequired } from "../html/elements";
import { readCleanPageText } from "../html/clean-page-text";
import { readListingHtml } from "../html/read-listing-html";
import { htmlToPlainText } from "../html/html-to-text";
import { extractListingDetailFromHtml } from "../html/job-posting";
import {
  readFailure,
  type StructuredAtsPosting,
  type StructuredAtsPostingProbeResult,
  type StructuredAtsPostingUnavailableEvidence,
} from "./feed-values";

/** Bounded idle timeout for reading external non-API employer destination HTML during Search. */
export const EMPLOYER_DESTINATION_HTML_TIMEOUT_MS = 8_000;

export interface EmployerDestinationHtmlPosting {
  requestedUrl: string;
  observedUrl: string;
  title: string;
  company: string | null;
  jobLocations: string[];
  locationDetails: string[];
  workModes: WorkMode[];
  employmentType: string | null;
  salaryText: string | null;
  postedAt: string | null;
  metadata: Record<string, unknown>;
  description: string;
}

export type EmployerDestinationHtmlProbeResult =
  | { status: "found"; posting: EmployerDestinationHtmlPosting }
  | { status: "structured_found"; posting: StructuredAtsPosting }
  | { status: "unavailable"; evidence: StructuredAtsPostingUnavailableEvidence }
  | {
      status: "redirected_generic";
      requestedUrl: string;
      landedUrl: string;
      observedAt: string;
    }
  | {
      status: "unverified";
      reason: "bot_check" | "sign_in" | "empty_or_shell" | "error";
      detail: string;
      httpStatus?: number;
    };

export interface EmployerDestinationHtmlHints {
  expectedTitle?: string;
  companyHint?: string;
  timeoutMs?: number;
  isGenericUrl?: (candidateUrl: string) => boolean;
}

export interface EmployerDestinationHtmlDeps {
  atsProviderForUrl(url: string): string | null;
  hasStructuredAtsPostingAdapter(url: string): boolean;
  isProviderBrandName(value: string): boolean;
  probeStructuredAtsPosting(
    input: ListingSearchReader,
    url: string,
    hints?: { companyHint?: string; singlePostingOnly?: boolean },
  ): Promise<StructuredAtsPostingProbeResult>;
}

const VALID_WORK_MODES = new Set<WorkMode>([
  "remote",
  "hybrid",
  "onsite",
  "flexible",
]);

function stripPageHeaderLines(cleanText: string): string {
  return cleanText
    .split("\n")
    .filter((line) => !/^(?:Page title|Site name):/u.test(line))
    .join("\n")
    .trim();
}

function extractFirstHeadingOrTitle(html: string): string {
  const h1 = htmlToPlainText(
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/iu.exec(html)?.[1] ?? "",
  )
    .replace(/\s+/gu, " ")
    .trim();
  if (h1 && h1.length <= 200) return h1;
  const pageTitle = htmlToPlainText(
    /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? "",
  )
    .replace(/\s+/gu, " ")
    .trim();
  return pageTitle && pageTitle.length <= 200 ? pageTitle : "";
}

/**
 * Source-generic HTTP and rendered reader for external non-API employer destination
 * pages discovered via aggregator apply links. Extracts factual employer-page
 * text, schema.org JobPosting JSON-LD metadata, HTTP 404/410 unavailability,
 * and generic careers-index redirects while failing gracefully on 403,
 * bot checks, sign-in walls, empty JS shells, or transient timeouts.
 */
export async function readEmployerDestinationHtml(
  input: ListingSearchReader,
  url: string,
  deps: EmployerDestinationHtmlDeps,
  hints?: EmployerDestinationHtmlHints,
): Promise<EmployerDestinationHtmlProbeResult> {
  const result = await readDestinationPage(input, url, deps, hints, false);
  if (result.status !== "unverified" || result.reason !== "empty_or_shell")
    return result;
  input.signal?.throwIfAborted();
  return readDestinationPage(input, url, deps, hints, true);
}

async function readDestinationPage(
  input: ListingSearchReader,
  url: string,
  deps: EmployerDestinationHtmlDeps,
  hints: EmployerDestinationHtmlHints | undefined,
  rendered: boolean,
): Promise<EmployerDestinationHtmlProbeResult> {
  const parsed = URL.parse(url);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return {
      status: "unverified",
      reason: "error",
      detail: "Destination URL is not an HTTP(S) web page.",
    };
  }

  let page: Awaited<ReturnType<ListingSearchReader["readPage"]>>;
  try {
    page = await input.readPage(url, {
      ...(input.signal ? { signal: input.signal } : {}),
      ...(rendered
        ? {
            rendered: true,
            ready: (html: string) =>
              Boolean(
                readListingHtml(html, hints?.expectedTitle ?? "").text.trim(),
              ),
          }
        : {
            idleTimeoutMs:
              hints?.timeoutMs ?? EMPLOYER_DESTINATION_HTML_TIMEOUT_MS,
          }),
    });
  } catch (error) {
    input.signal?.throwIfAborted();
    const observedAt = new Date().toISOString();
    if (
      error instanceof DiscoveryPageReadError &&
      (error.status === 404 || error.status === 410)
    ) {
      const observedUrl = error.finalUrl ?? url;
      const provider = deps.atsProviderForUrl(observedUrl) ?? "employer_page";
      return {
        status: "unavailable",
        evidence: {
          provider,
          requestedUrl: url,
          observedUrl,
          observedAt,
          reason: "http_not_found",
          status: error.status,
          detail: `Employer destination page returned HTTP ${error.status} at ${observedAt}.`,
        },
      };
    }
    return {
      status: "unverified",
      reason: "error",
      ...(error instanceof DiscoveryPageReadError
        ? { httpStatus: error.status }
        : {}),
      detail: `Employer destination page lookup failed (${readFailure(error)}).`,
    };
  }

  const observedUrl = page.finalUrl || url;
  if (hints?.isGenericUrl?.(observedUrl)) {
    return {
      status: "redirected_generic",
      requestedUrl: url,
      landedUrl: observedUrl,
      observedAt: new Date().toISOString(),
    };
  }

  // If a vanity employer URL redirected onto a recognized structured ATS
  // single-posting endpoint, prefer its structured JSON when available.
  if (observedUrl !== url && deps.hasStructuredAtsPostingAdapter(observedUrl)) {
    const atsProbe = await deps.probeStructuredAtsPosting(input, observedUrl, {
      ...(hints?.companyHint ? { companyHint: hints.companyHint } : {}),
      singlePostingOnly: true,
    });
    if (atsProbe.status === "found") {
      return { status: "structured_found", posting: atsProbe.posting };
    }
    if (atsProbe.status === "unavailable") {
      return { status: "unavailable", evidence: atsProbe.evidence };
    }
  }

  const rawHtml = page.html ?? "";
  if (blockedByCheck(rawHtml)) {
    return {
      status: "unverified",
      reason: "bot_check",
      detail: "Employer destination page presented a bot-check interstitial.",
    };
  }
  if (listingSignInRequired(rawHtml)) {
    return {
      status: "unverified",
      reason: "sign_in",
      detail: "Employer destination page required sign-in.",
    };
  }

  const expectedTitle = hints?.expectedTitle?.trim() || null;
  const structured = extractListingDetailFromHtml({
    html: rawHtml,
    url: observedUrl,
    expectedTitle,
  });
  const body = readListingHtml(
    rawHtml,
    expectedTitle ?? "",
    page.visibleText,
    observedUrl,
  );
  if (
    !structured &&
    body.text.trim().length < 200 &&
    /(?:id=["'](?:cf-chl|challenge-form)|challenge-platform|cf-turnstile)/iu.test(
      rawHtml,
    )
  ) {
    return {
      status: "unverified",
      reason: "bot_check",
      detail: "Employer destination page presented a security challenge.",
    };
  }

  const cleanText = body.scopedLinks
    ? body.text
    : readCleanPageText(rawHtml, { stripNavAndFooter: true });
  const cleanBodyOnly = stripPageHeaderLines(cleanText);
  const hasVisibleBody = body.text.trim().length >= 25;
  const hasCleanBody = cleanBodyOnly.length >= 25;
  if (!structured && body.renderSuggested && !hasVisibleBody) {
    return {
      status: "unverified",
      reason: "empty_or_shell",
      detail: "Employer destination page was an unrendered script shell.",
    };
  }
  if (!structured && !hasVisibleBody && !hasCleanBody) {
    return {
      status: "unverified",
      reason: "empty_or_shell",
      detail:
        "Employer destination page did not contain readable posting content.",
    };
  }

  const visibleText =
    cleanBodyOnly.length >= body.text.trim().length
      ? cleanText
      : body.text.trim();
  const structuredDesc = structured?.description.trim() ?? "";
  const normalizedVisible = visibleText.replace(/\s+/gu, " ");
  const normalizedStructured = structuredDesc.replace(/\s+/gu, " ");
  let description = visibleText;
  if (
    structuredDesc &&
    (!normalizedVisible || !normalizedVisible.includes(normalizedStructured))
  ) {
    description = visibleText
      ? `${visibleText}\n\nPublished JobPosting description:\n${structuredDesc}`
      : structuredDesc;
  }
  description = description.trim();
  if (!description && !structured) {
    return {
      status: "unverified",
      reason: "empty_or_shell",
      detail: "Employer destination page yielded no readable text.",
    };
  }

  const title =
    structured?.title?.trim() ||
    extractFirstHeadingOrTitle(rawHtml) ||
    expectedTitle ||
    "Employer posting";
  const rawCompany = structured?.company?.trim() ?? "";
  const company =
    rawCompany && !deps.isProviderBrandName(rawCompany) ? rawCompany : null;
  const jobLocations = structured?.location
    ? structured.location
        .split(" · ")
        .map((part) => part.trim())
        .filter(Boolean)
    : [];
  const workModes = (structured?.workModeHints ?? []).filter(
    (mode): mode is WorkMode => VALID_WORK_MODES.has(mode as WorkMode),
  );
  const metadata: Record<string, unknown> = {
    ...(structured?.publishedWorkFacts ?? {}),
    ...(structured?.validThrough
      ? { validThrough: structured.validThrough }
      : {}),
    ...(structured?.postedAtText && !structured.postedAt
      ? { datePostedText: structured.postedAtText }
      : {}),
  };

  return {
    status: "found",
    posting: {
      requestedUrl: url,
      observedUrl,
      title,
      company,
      jobLocations,
      locationDetails: [],
      workModes,
      employmentType: structured?.employmentType ?? null,
      salaryText: structured?.salaryText ?? null,
      postedAt: structured?.postedAt ?? null,
      metadata,
      description,
    },
  };
}
