import type { Page } from "playwright";
import type { AgentDiscoveryOptions } from "../runtime-types";

// These query params vary per warm page instance and do not change the reusable
// page surface we compare against for warm-session reuse.
export const DEFAULT_WARM_REUSE_REMOVABLE_QUERY_PARAMS = [
  "currentJobId",
  "selectedJobId",
  "jobId",
  "trk",
  "trackingId",
];

export async function bringPageToFrontBestEffort(
  page: Pick<Page, "bringToFront">,
  timeoutMs = 1_000,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | null = null;

  try {
    await Promise.race([
      page.bringToFront().catch(() => undefined),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

export function isHttpUrlLike(value: string | null | undefined): boolean {
  if (!value) {
    return false;
  }

  return /^https?:\/\//iu.test(value.trim());
}

function is404LikeUrl(value: string): boolean {
  try {
    const parsedUrl = new URL(value);
    return /(^|\/)(404|not-found)(\/|$)/iu.test(parsedUrl.pathname);
  } catch {
    return false;
  }
}

export function normalizeWarmReuseUrl(
  value: string | null | undefined,
  options?: { removableQueryParams?: readonly string[] },
): string | null {
  const normalizedValue = typeof value === "string" ? value.trim() : "";
  if (!normalizedValue || !isHttpUrlLike(normalizedValue)) {
    return null;
  }

  try {
    const parsedUrl = new URL(normalizedValue);
    const removableQueryParams =
      options?.removableQueryParams ??
      DEFAULT_WARM_REUSE_REMOVABLE_QUERY_PARAMS;
    for (const key of removableQueryParams) {
      parsedUrl.searchParams.delete(key);
    }
    parsedUrl.hash = "";
    return parsedUrl.toString();
  } catch {
    return null;
  }
}

export function areStructurallyEquivalentHttpUrls(
  left: string | null | undefined,
  right: string | null | undefined,
  options?: { removableQueryParams?: readonly string[] },
): boolean {
  const normalizedLeft = normalizeWarmReuseUrl(left, options);
  const normalizedRight = normalizeWarmReuseUrl(right, options);

  return normalizedLeft !== null && normalizedLeft === normalizedRight;
}

function hostMatchesNavigationPolicy(
  pageUrl: string,
  navigationHostnames: readonly string[],
): boolean {
  if (navigationHostnames.length === 0) {
    return true;
  }

  try {
    const parsedPageUrl = new URL(pageUrl);
    const pageHostname = parsedPageUrl.hostname.toLowerCase();

    return navigationHostnames.some((hostname) => {
      const normalizedHostname = hostname.trim().toLowerCase();
      return (
        pageHostname === normalizedHostname ||
        pageHostname.endsWith(`.${normalizedHostname}`)
      );
    });
  } catch {
    return false;
  }
}

export function isWarmPageReusable(input: {
  pageUrl: string;
  options: Pick<
    AgentDiscoveryOptions,
    "startingUrls" | "navigationHostnames" | "relevantUrlSubstrings"
  >;
}): boolean {
  const normalizedPageUrl = normalizeWarmReuseUrl(input.pageUrl);
  if (!normalizedPageUrl || is404LikeUrl(normalizedPageUrl)) {
    return false;
  }

  if (
    !hostMatchesNavigationPolicy(
      normalizedPageUrl,
      input.options.navigationHostnames,
    )
  ) {
    return false;
  }

  if (
    input.options.startingUrls.some(
      (startingUrl) => normalizeWarmReuseUrl(startingUrl) === normalizedPageUrl,
    )
  ) {
    return true;
  }

  const hasConcreteStartingQuery = input.options.startingUrls.some(
    (startingUrl) => {
      const normalizedStartingUrl = normalizeWarmReuseUrl(startingUrl);
      if (!normalizedStartingUrl) {
        return false;
      }

      try {
        return new URL(normalizedStartingUrl).searchParams.size > 0;
      } catch {
        return false;
      }
    },
  );
  if (hasConcreteStartingQuery) {
    return false;
  }

  const relevantUrlSubstrings =
    input.options.relevantUrlSubstrings
      ?.map((substring) => substring.trim().toLowerCase())
      .filter(Boolean) ?? [];

  if (relevantUrlSubstrings.length === 0) {
    return false;
  }

  const normalizedCandidate = normalizedPageUrl.toLowerCase();
  return relevantUrlSubstrings.some((substring) =>
    normalizedCandidate.includes(substring),
  );
}

export function isLikelyStalePage(
  page: Pick<Page, "url" | "isClosed">,
): boolean {
  return page.isClosed() || !isHttpUrlLike(page.url());
}

export function selectLiveHttpPage<
  TPage extends Pick<Page, "url" | "isClosed">,
>(pages: readonly TPage[]): TPage | null {
  for (let index = pages.length - 1; index >= 0; index -= 1) {
    const candidate = pages[index];
    if (candidate && !isLikelyStalePage(candidate)) {
      return candidate;
    }
  }

  return null;
}
