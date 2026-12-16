import { createConnectionIdleTimeout } from "@nestor/core";
import { yieldToEventLoop } from "@nestor/core";
import { isDeepStrictEqual } from "node:util";
import {
  readDiscoveryPreparation,
  readPreparedMatchAssessmentPostingFingerprint,
  computeMatchAssessmentPostingFingerprint,
  JobPostingSchema,
  SourceIntelligenceArtifactSchema,
  type SourceIntelligenceArtifact,
  type JobDiscoveryCollectionMethod,
  type JobDiscoveryTarget,
  type JobPosting,
  type JobSource,
  type SourceDebugWorkerAttempt,
  type SourceInstructionArtifact,
} from "@nestor/contracts";
import {
  isRuntimeStopNotice,
  isSourceDebugRunDiagnostic,
} from "./source-instruction-evidence";
import { normalizeText, uniqueStrings } from "./shared";
import {
  DISCOVERY_READER_LOST_ERROR,
  type DiscoveryFeedTask,
  type DiscoveryFeedResult,
} from "@nestor/contracts";
import {
  getDiscoveryFeedExecutor,
  rememberPreparedDiscoveryPosting,
} from "./discovery-feed-executor";
import { toProviderAwarePosting } from "./discovery-posting-normalization";
import {
  rememberPreparedListingContent,
  prepareJobIdentity,
  rememberPreparedJobIdentity,
} from "./job-identity";
import {
  prepareDiscoveryPosting,
  prepareBodySalaryRange,
  rememberPreparedBodySalaryRange,
} from "./discovery-posting-preparation";
import {
  createDiscoveryListingFingerprints,
  rememberDiscoveryListingFingerprints,
} from "./workspace-discovery-ledger";

type PublicApiFieldPath = readonly string[];
type PublicApiFieldSelector = readonly PublicApiFieldPath[];
type PublicApiResponseAdapter = {
  itemsPath: PublicApiFieldPath | null;
  itemsShape?: "array" | "single";
  invalidPayloadMessage: string;
  fields: {
    sourceJobId: PublicApiFieldSelector;
    title: PublicApiFieldSelector;
    canonicalUrl: PublicApiFieldSelector;
    applicationUrl?: PublicApiFieldSelector;
    location?: PublicApiFieldSelector;
    description?: PublicApiFieldSelector;
    additionalDescription?: PublicApiFieldSelector;
    descriptionSections?: PublicApiFieldPath;
    postedAt?: PublicApiFieldSelector;
    updatedAt?: PublicApiFieldSelector;
    workplaceType?: PublicApiFieldSelector;
    employmentType?: PublicApiFieldSelector;
    department?: PublicApiFieldSelector;
    team?: PublicApiFieldSelector;
    company?: PublicApiFieldSelector;
  };
};

type NormalizedPublicApiJobRecord = {
  sourceJobId: string | null;
  title: string | null;
  company: string | null;
  canonicalUrl: string | null;
  applicationUrl: string | null;
  location: string | null;
  description: string | null;
  workplaceType: string | null;
  postedAtValue: string | number | null;
  providerUpdatedAtValue: string | number | null;
  employmentType: string | null;
  department: string | null;
  team: string | null;
};

type ResolvedSourceCapability = {
  key: "greenhouse" | "lever" | "linkedin" | "ashby" | "workday" | "icims";
  label: string;
  confidence: number;
  apiAvailability: "available" | "not_supported" | "unconfirmed";
  publicApiUrlTemplate: string | null;
  boardToken: string | null;
  boardSlug: string | null;
  providerIdentifier: string;
};

type SourceCapabilityRule = {
  key: ResolvedSourceCapability["key"];
  label: ResolvedSourceCapability["label"];
  confidence: ResolvedSourceCapability["confidence"];
  apiAvailability: ResolvedSourceCapability["apiAvailability"];
  hostnames: {
    exact?: readonly string[];
    suffixes?: readonly string[];
    contains?: readonly string[];
  };
  resolve: (url: URL) =>
    | (Omit<
        ResolvedSourceCapability,
        "key" | "label" | "confidence" | "apiAvailability"
      > & {
        apiAvailability?: ResolvedSourceCapability["apiAvailability"];
      })
    | null;
};

const PUBLIC_API_RESPONSE_ADAPTERS = {
  greenhouse: {
    itemsPath: ["jobs"],
    invalidPayloadMessage: "Public provider API returned an invalid payload.",
    fields: {
      sourceJobId: [["id"]],
      title: [["title"]],
      canonicalUrl: [["absolute_url"]],
      applicationUrl: [["absolute_url"]],
      location: [["location", "name"]],
      description: [["content"]],
      postedAt: [["first_published"]],
      updatedAt: [["updated_at"]],
      company: [["company_name"], ["company", "name"]],
    },
  },
  lever: {
    itemsPath: null,
    invalidPayloadMessage: "Public provider API returned an invalid payload.",
    fields: {
      sourceJobId: [["id"]],
      title: [["text"]],
      canonicalUrl: [["hostedUrl"]],
      applicationUrl: [["applyUrl"], ["hostedUrl"]],
      location: [["categories", "location"]],
      description: [["descriptionPlain"], ["description"]],
      additionalDescription: [["additionalPlain"], ["additional"]],
      descriptionSections: ["lists"],
      postedAt: [["createdAt"]],
      workplaceType: [["workplaceType"]],
      employmentType: [["categories", "commitment"]],
      department: [["categories", "department"]],
      team: [["categories", "team"]],
      company: [["company"], ["company_name"]],
    },
  },
  ashby: {
    itemsPath: ["jobs"],
    invalidPayloadMessage: "Public provider API returned an invalid payload.",
    fields: {
      sourceJobId: [["id"]],
      title: [["title"]],
      canonicalUrl: [["jobUrl"]],
      applicationUrl: [["applyUrl"], ["jobUrl"]],
      location: [["location"]],
      description: [["descriptionPlain"], ["descriptionHtml"]],
      postedAt: [["publishedAt"]],
      workplaceType: [["workplaceType"]],
      employmentType: [["employmentType"]],
      department: [["department"]],
      team: [["team"]],
      company: [["organizationName"], ["companyName"], ["company_name"], ["company", "name"]],
    },
  },
  workday: {
    itemsPath: ["jobPostingInfo"],
    itemsShape: "single",
    invalidPayloadMessage: "Public provider API returned an invalid payload.",
    fields: {
      sourceJobId: [["jobReqId"]],
      title: [["title"]],
      canonicalUrl: [["externalUrl"]],
      applicationUrl: [["applyUrl"], ["externalUrl"]],
      location: [["location"]],
      description: [["jobDescription"]],
      postedAt: [["startDate"]],
      employmentType: [["timeType"]],
      company: [["companyName"], ["company", "name"]],
    },
  },
} satisfies Record<string, PublicApiResponseAdapter>;

const SOURCE_CAPABILITY_RULES = [
  {
    key: "greenhouse",
    label: "Greenhouse",
    confidence: 0.95,
    apiAvailability: "available",
    hostnames: {
      exact: [
        "boards.greenhouse.io",
        "job-boards.greenhouse.io",
        "boards.eu.greenhouse.io",
        "job-boards.eu.greenhouse.io",
      ],
    },
    resolve(url: URL) {
      const boardKey = url.pathname.split("/").filter(Boolean)[0] ?? null;
      if (!boardKey) {
        return null;
      }

      return {
        publicApiUrlTemplate: `https://boards-api.greenhouse.io/v1/boards/${boardKey}/jobs?content=true`,
        boardToken: boardKey,
        boardSlug: null,
        providerIdentifier: boardKey,
      };
    },
  },
  {
    key: "lever",
    label: "Lever",
    confidence: 0.95,
    apiAvailability: "available",
    hostnames: {
      suffixes: ["lever.co"],
    },
    resolve(url: URL) {
      const boardKey = url.pathname.split("/").filter(Boolean)[0] ?? null;
      if (!boardKey) {
        return null;
      }
      const apiHostname = url.hostname
        .toLocaleLowerCase()
        .endsWith(".eu.lever.co")
        ? "api.eu.lever.co"
        : "api.lever.co";

      return {
        publicApiUrlTemplate: `https://${apiHostname}/v0/postings/${boardKey}?mode=json`,
        boardToken: null,
        boardSlug: boardKey,
        providerIdentifier: boardKey,
      };
    },
  },
  {
    key: "linkedin",
    label: "LinkedIn Jobs",
    confidence: 0.98,
    apiAvailability: "not_supported",
    hostnames: {
      suffixes: ["linkedin.com"],
    },
    resolve() {
      return {
        publicApiUrlTemplate: null,
        boardToken: null,
        boardSlug: null,
        providerIdentifier: "linkedin_jobs",
      };
    },
  },
  {
    key: "ashby",
    label: "Ashby",
    confidence: 0.85,
    apiAvailability: "available",
    hostnames: {
      suffixes: ["ashbyhq.com"],
    },
    resolve(url: URL) {
      const boardSlug = url.pathname.split("/").filter(Boolean)[0] ?? null;
      if (!boardSlug) {
        return null;
      }
      return {
        publicApiUrlTemplate: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(boardSlug)}`,
        boardToken: null,
        boardSlug,
        providerIdentifier: boardSlug,
      };
    },
  },
  {
    key: "workday",
    label: "Workday",
    confidence: 0.84,
    apiAvailability: "unconfirmed",
    hostnames: {
      suffixes: ["myworkdayjobs.com"],
    },
    resolve(url: URL) {
      const hostname = url.hostname.toLowerCase();
      const pathSegments = url.pathname.split("/").filter(Boolean);
      const jobSegmentIndex = pathSegments.findIndex(
        (segment) => segment.toLowerCase() === "job",
      );
      const siteId =
        jobSegmentIndex > 0
          ? (pathSegments[jobSegmentIndex - 1] ?? null)
          : null;
      const jobPath =
        jobSegmentIndex >= 0
          ? pathSegments.slice(jobSegmentIndex + 1).join("/")
          : "";
      const tenant = hostname.split(".")[0] ?? null;
      const hasExactJobApi = Boolean(tenant && siteId && jobPath);
      return {
        apiAvailability: hasExactJobApi ? "available" : "unconfirmed",
        publicApiUrlTemplate: hasExactJobApi
          ? `https://${hostname}/wday/cxs/${encodeURIComponent(tenant!)}/${encodeURIComponent(siteId!)}/job/${jobPath.split("/").map(encodeUrlPathSegment).join("/")}`
          : null,
        boardToken: null,
        boardSlug: siteId,
        providerIdentifier: hostname,
      };
    },
  },
  {
    key: "icims",
    label: "iCIMS",
    confidence: 0.82,
    apiAvailability: "not_supported",
    hostnames: {
      suffixes: ["icims.com", "icims.eu"],
    },
    resolve(url: URL) {
      const hostname = url.hostname.toLowerCase();
      return {
        publicApiUrlTemplate: null,
        boardToken: null,
        boardSlug: null,
        providerIdentifier: hostname,
      };
    },
  },
] satisfies readonly SourceCapabilityRule[];

function matchesSourceCapabilityHostname(
  hostname: string,
  rule: SourceCapabilityRule,
): boolean {
  const normalizedHostname = hostname.toLowerCase();
  return Boolean(
    rule.hostnames.exact?.includes(normalizedHostname) ||
    rule.hostnames.suffixes?.some(
      (suffix) =>
        normalizedHostname === suffix ||
        normalizedHostname.endsWith(`.${suffix}`),
    ) ||
    rule.hostnames.contains?.some((fragment) =>
      normalizedHostname.includes(fragment),
    ),
  );
}

export type ReusableRouteKind =
  SourceIntelligenceArtifact["collection"]["startingRoutes"][number]["kind"];

const LISTING_ROUTE_KEYWORDS = [
  "job",
  "jobs",
  "career",
  "careers",
  "opening",
  "openings",
  "position",
  "positions",
  "vacancy",
  "vacancies",
  "konkurs",
  "pune",
  "pozit",
  "karriere",
  "apliko",
];

function parseOptionalString(value: unknown): { value: string } | null {
  return typeof value === "string" ? { value } : null;
}

function parseNullableString(value: unknown): { value: string | null } | null {
  if (value == null) {
    return { value: null };
  }

  return typeof value === "string" ? { value } : null;
}

function parseNullableStringOrNumber(
  value: unknown,
): { value: string | number | null } | null {
  if (value == null) {
    return { value: null };
  }

  if (typeof value === "string") {
    return { value };
  }

  return typeof value === "number" && Number.isFinite(value) ? { value } : null;
}

function getValueAtPath(
  value: unknown,
  path: readonly string[] | null,
): unknown {
  if (path == null) {
    return value;
  }

  let current: unknown = value;
  for (const segment of path) {
    if (!current || typeof current !== "object") {
      return undefined;
    }

    current = (current as Record<string, unknown>)[segment];
  }

  return current;
}

function getFirstValueAtPaths(
  record: Record<string, unknown>,
  selectors: PublicApiFieldSelector | undefined,
): unknown {
  if (!selectors) {
    return undefined;
  }

  for (const path of selectors) {
    const value = getValueAtPath(record, path);
    if (value !== undefined) {
      return value;
    }
  }

  return undefined;
}

type ParsedPublicApiRecordArray = {
  records: Record<string, unknown>[];
  skippedMalformedCount: number;
};

/**
 * Parses the provider item collection one entry at a time: isolated malformed
 * records are skipped and counted so a single bad entry cannot hide an entire
 * board, while a wrong payload shape (or a payload where nothing usable
 * remains) still fails loudly. No partial-skip threshold is applied beyond
 * that; any number of usable records is worth returning.
 */
function parsePublicApiRecordArray(
  value: unknown,
  adapter: PublicApiResponseAdapter,
): ParsedPublicApiRecordArray {
  const itemsValue = getValueAtPath(value, adapter.itemsPath);
  if (itemsValue == null) {
    // A missing feed (for example a JSON error response) is not an empty list.
    throw new Error(adapter.invalidPayloadMessage);
  }

  if (adapter.itemsShape === "single") {
    if (
      !itemsValue ||
      typeof itemsValue !== "object" ||
      Array.isArray(itemsValue)
    ) {
      throw new Error(adapter.invalidPayloadMessage);
    }
    return {
      records: [itemsValue as Record<string, unknown>],
      skippedMalformedCount: 0,
    };
  }

  if (!Array.isArray(itemsValue)) {
    throw new Error(adapter.invalidPayloadMessage);
  }

  const records: Record<string, unknown>[] = [];
  let skippedMalformedCount = 0;
  for (const item of itemsValue) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skippedMalformedCount += 1;
      continue;
    }

    records.push(item as Record<string, unknown>);
  }

  if (records.length === 0 && skippedMalformedCount > 0) {
    throw new Error(adapter.invalidPayloadMessage);
  }

  return { records, skippedMalformedCount };
}

function parsePublicApiJobRecords(
  value: unknown,
  adapter: PublicApiResponseAdapter,
): {
  records: NormalizedPublicApiJobRecord[];
  skippedMalformedCount: number;
} {
  const { records, skippedMalformedCount } = parsePublicApiRecordArray(
    value,
    adapter,
  );
  const topLevelCompany =
    value && typeof value === "object" && !Array.isArray(value)
      ? (parseNullableString(
          getFirstValueAtPaths(value as Record<string, unknown>, [
            ["organizationName"],
            ["companyName"],
            ["company_name"],
            ["company", "name"],
            ["organization", "name"],
          ]),
        )?.value ?? null)
      : null;

  return {
    records: records.map((record) => {
      const sourceJobIdValue = getFirstValueAtPaths(
        record,
        adapter.fields.sourceJobId,
      );
      const sourceJobId =
        typeof sourceJobIdValue === "string" ||
        typeof sourceJobIdValue === "number"
          ? String(sourceJobIdValue)
          : null;

      const descriptionParts = [
        parseNullableString(
          getFirstValueAtPaths(record, adapter.fields.description),
        )?.value ?? null,
        parseNullableString(
          getFirstValueAtPaths(record, adapter.fields.additionalDescription),
        )?.value ?? null,
        ...parsePublicApiDescriptionSections(
          getValueAtPath(record, adapter.fields.descriptionSections ?? null),
        ),
      ].filter((part): part is string => Boolean(part?.trim()));

      const recordCompany =
        parseNullableString(
          getFirstValueAtPaths(record, adapter.fields.company),
        )?.value ?? topLevelCompany;

      return {
        sourceJobId,
        title:
          parseOptionalString(
            getFirstValueAtPaths(record, adapter.fields.title),
          )?.value ?? null,
        company: recordCompany,
        canonicalUrl:
          parseOptionalString(
            getFirstValueAtPaths(record, adapter.fields.canonicalUrl),
          )?.value ?? null,
        applicationUrl:
          parseNullableString(
            getFirstValueAtPaths(record, adapter.fields.applicationUrl),
          )?.value ?? null,
        location:
          parseNullableString(
            getFirstValueAtPaths(record, adapter.fields.location),
          )?.value ?? null,
        description: descriptionParts.join("\n\n") || null,
        workplaceType:
          parseNullableString(
            getFirstValueAtPaths(record, adapter.fields.workplaceType),
          )?.value ?? null,
        postedAtValue:
          parseNullableStringOrNumber(
            getFirstValueAtPaths(record, adapter.fields.postedAt),
          )?.value ?? null,
        providerUpdatedAtValue:
          parseNullableStringOrNumber(
            getFirstValueAtPaths(record, adapter.fields.updatedAt),
          )?.value ?? null,
        employmentType:
          parseNullableString(
            getFirstValueAtPaths(record, adapter.fields.employmentType),
          )?.value ?? null,
        department:
          parseNullableString(
            getFirstValueAtPaths(record, adapter.fields.department),
          )?.value ?? null,
        team:
          parseNullableString(getFirstValueAtPaths(record, adapter.fields.team))
            ?.value ?? null,
      };
    }),
    skippedMalformedCount,
  };
}

function parsePublicApiDescriptionSections(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") {
      return [];
    }

    const record = entry as Record<string, unknown>;
    const heading = typeof record.text === "string" ? record.text.trim() : "";
    const contentValue =
      typeof record.contentPlain === "string"
        ? record.contentPlain
        : typeof record.content === "string"
          ? record.content
          : "";
    const content = contentValue.trim();
    if (!heading && !content) {
      return [];
    }

    return [[heading, content].filter(Boolean).join("\n")];
  });
}

function tryParseUrl(value: string | null | undefined): URL | null {
  if (!value) {
    return null;
  }

  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function extractUrlsFromText(text: string): string[] {
  return (text.match(/https?:\/\/[^\s)\]>",]+/gi) ?? []).map((match) =>
    match.replace(/[.,;:!?)\]>"]+$/g, ""),
  );
}

function extractSameHostUrls(
  target: JobDiscoveryTarget,
  lines: readonly string[],
) {
  const anchorUrl = tryParseUrl(target.startingUrl);
  if (!anchorUrl) {
    return [] as string[];
  }

  const values = lines.flatMap((line) =>
    extractUrlsFromText(line).flatMap((candidate) => {
      const parsed = tryParseUrl(candidate);
      if (!parsed || parsed.hostname !== anchorUrl.hostname) {
        return [];
      }

      parsed.hash = "";
      return [parsed.toString()];
    }),
  );

  return uniqueStrings(values);
}

function detectProvider(target: JobDiscoveryTarget, urls: readonly string[]) {
  const parsedUrls = [target.startingUrl, ...urls].flatMap((value) => {
    const parsed = tryParseUrl(value);
    return parsed ? [parsed] : [];
  });

  for (const parsedUrl of parsedUrls) {
    for (const rule of SOURCE_CAPABILITY_RULES) {
      if (!matchesSourceCapabilityHostname(parsedUrl.hostname, rule)) {
        continue;
      }

      const resolved = rule.resolve(parsedUrl);
      if (!resolved) {
        continue;
      }

      return {
        key: rule.key,
        label: rule.label,
        confidence: rule.confidence,
        apiAvailability: rule.apiAvailability,
        ...resolved,
      };
    }
  }

  return null;
}

function encodeUrlPathSegment(value: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(value));
  } catch {
    return encodeURIComponent(value);
  }
}

function decodeRoutePathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname).toLowerCase();
  } catch {
    return pathname.toLowerCase();
  }
}

const AUTH_OR_ACCOUNT_PATH_SEGMENTS = new Set([
  "sign-up",
  "signup",
  "sign-in",
  "signin",
  "log-in",
  "login",
  "log-out",
  "logout",
  "register",
  "registration",
  "auth",
  "oauth",
  "sso",
  "account",
  "accounts",
  "password",
  "forgot-password",
  "reset-password",
  "verify-email",
  "session",
  "sessions",
  "onboarding",
]);

const PAGINATION_QUERY_KEYS = new Set([
  "page",
  "p",
  "pg",
  "pagenumber",
  "page_number",
  "offset",
  "cursor",
]);

const APPLICATION_PATH_SEGMENTS = new Set([
  "apply",
  "application",
  "applications",
]);

function isAuthOrAccountRoutePath(pathname: string): boolean {
  const segments = pathname
    .split("/")
    .map((segment) => segment.trim().toLowerCase())
    .filter(Boolean);
  return segments.some((segment) => AUTH_OR_ACCOUNT_PATH_SEGMENTS.has(segment));
}

function isAuthOrAccountRouteUrl(url: string): boolean {
  const parsed = tryParseUrl(url);
  if (!parsed) {
    return false;
  }
  return isAuthOrAccountRoutePath(decodeRoutePathname(parsed.pathname));
}

function isApplicationRoutePath(pathname: string): boolean {
  const segments = pathname
    .split("/")
    .map((segment) => segment.trim().toLowerCase())
    .filter(Boolean);
  return segments.some((segment) => APPLICATION_PATH_SEGMENTS.has(segment));
}

function isApplicationRouteUrl(url: string): boolean {
  const parsed = tryParseUrl(url);
  if (!parsed) {
    return false;
  }
  const pathname = decodeRoutePathname(parsed.pathname);
  return isApplicationRoutePath(pathname) || pathname.includes("apply");
}

function decodeQueryValueForPlaceholderCheck(value: string): string {
  let decoded = value;
  for (let pass = 0; pass < 2; pass += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) {
        break;
      }
      decoded = next;
    } catch {
      break;
    }
  }
  return decoded;
}

function hasPlaceholderPaginationQuery(search: string): boolean {
  if (!search) {
    return false;
  }

  const params = new URLSearchParams(search);
  for (const [rawKey, rawValue] of params.entries()) {
    const value = rawValue.trim();
    if (!value) {
      continue;
    }

    const decoded = decodeQueryValueForPlaceholderCheck(value);
    // Closed, unclosed, or percent-encoded angle/curly/square-bracket
    // placeholders on any query parameter (e.g. ?page=<N>, ?query=%3Cterm,
    // ?q={query}, ?q=[query]) are documentation templates, not runnable URLs.
    if (
      /[<>{}]/.test(value) ||
      /[<>{}]/.test(decoded) ||
      /^\[/.test(value) ||
      /^\[/.test(decoded)
    ) {
      return true;
    }

    const key = rawKey.toLowerCase();
    if (!PAGINATION_QUERY_KEYS.has(key)) {
      continue;
    }

    if (/^\d+$/.test(value)) {
      continue;
    }

    if (
      key === "p"
        ? /^(?:n|x|#)$/i.test(value)
        : /^(?:[a-z]|num|number|page|offset|cursor|#)$/i.test(value)
    ) {
      return true;
    }
  }

  return false;
}

function isBrokenOrTemplatedRoutePath(
  pathname: string,
  search: string,
): boolean {
  const normalizedSearch = search.toLowerCase();
  const routeText = `${pathname}${normalizedSearch}`;
  return (
    /(^|\/)404($|\/)/.test(pathname) ||
    routeText.includes("not-found") ||
    /(^|\/)\{[^/]*\}?($|\/)/.test(pathname) ||
    /(^|\/)<[^/]*>?($|\/)/.test(pathname) ||
    /(^|\/):[a-z0-9_-]+($|\/)/i.test(pathname) ||
    // A query placeholder ("?keywords=:keyword", "?q={query}", "?query=%3Cterm") is a template.
    /[?&][^=&]+=(?::|%3a|\{|%7b|<|%3c|\[|%5b)/i.test(normalizedSearch) ||
    hasPlaceholderPaginationQuery(search)
  );
}

function inferRouteKind(url: string): ReusableRouteKind {
  const parsed = tryParseUrl(url);
  const pathname = decodeRoutePathname(parsed?.pathname ?? "");
  const rawSearch = parsed?.search ?? "";
  const search = rawSearch.toLowerCase();
  const normalized = normalizeText(`${pathname} ${search}`);
  const pathSegments = pathname.split("/").filter(Boolean);
  const leafSegment = pathSegments[pathSegments.length - 1] ?? "";
  const parentSegment = pathSegments[pathSegments.length - 2] ?? "";

  if (isBrokenOrTemplatedRoutePath(pathname, rawSearch)) {
    return "detail";
  }

  if (isAuthOrAccountRoutePath(pathname)) {
    return "anchor";
  }

  if (isApplicationRoutePath(pathname)) {
    return "apply";
  }

  if (
    pathname.includes("search") ||
    pathname.includes("filter") ||
    search.includes("search")
  ) {
    return "search";
  }

  if (
    pathname.includes("collection") ||
    pathname.includes("recommended") ||
    pathname.includes("recommendation")
  ) {
    return "collection";
  }

  if (pathname.includes("apply")) {
    return "apply";
  }

  if (
    pathname.includes("/view/") ||
    ([
      "job",
      "jobs",
      "opening",
      "openings",
      "position",
      "positions",
      "role",
      "roles",
    ].includes(parentSegment) &&
      ![
        "search",
        "filter",
        "filters",
        "results",
        "recommended",
        "recommendations",
        "collection",
        "collections",
        "curated",
        "all",
        "list",
        "listing",
        "listings",
        "careers",
        "jobs",
        "openings",
        "positions",
        "roles",
      ].includes(leafSegment))
  ) {
    return "detail";
  }

  if (LISTING_ROUTE_KEYWORDS.some((keyword) => normalized.includes(keyword))) {
    return "listing";
  }

  return "anchor";
}

/**
 * The kind the model gave a route stands (ADR 0041); the address only fills in
 * when nothing said what the route is.
 */
export function resolveRouteKindForReuse(
  url: string,
  preferredKind: ReusableRouteKind | null = null,
): ReusableRouteKind {
  return preferredKind ?? inferRouteKind(url);
}

export function canonicalizeRouteForReuse(
  value: string,
  anchorUrl: URL | null,
): string | null {
  const parsed = tryParseUrl(value);
  if (
    !parsed ||
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  ) {
    return null;
  }

  if (anchorUrl && parsed.hostname !== anchorUrl.hostname) {
    return null;
  }

  for (const key of [
    "currentJobId",
    "selectedJobId",
    "jobId",
    "trk",
    "trackingId",
  ]) {
    parsed.searchParams.delete(key);
  }

  parsed.hash = "";

  const pathname = decodeRoutePathname(parsed.pathname);
  if (isBrokenOrTemplatedRoutePath(pathname, parsed.search)) {
    return null;
  }

  return parsed.toString();
}

export function shouldKeepRouteForReuse(input: {
  url: string;
  kind: ReturnType<typeof inferRouteKind>;
  targetStartingUrl: string;
}): boolean {
  if (input.url === input.targetStartingUrl) {
    return true;
  }

  if (
    isAuthOrAccountRouteUrl(input.url) ||
    isApplicationRouteUrl(input.url)
  ) {
    return false;
  }

  return (
    input.kind === "search" ||
    input.kind === "collection" ||
    input.kind === "listing"
  );
}

function uniqueRoutes(
  routes: Array<{
    url: string;
    label: string;
    kind: "anchor" | "listing" | "search" | "detail" | "apply" | "collection";
    confidence: number;
  }>,
) {
  const seen = new Set<string>();

  return routes.flatMap((route) => {
    if (seen.has(route.url)) {
      return [];
    }

    seen.add(route.url);
    return [route];
  });
}

function inferPreferredCollectionMethod(
  provider: SourceIntelligenceArtifact["provider"],
  routes: readonly { kind: string }[],
  existing: SourceInstructionArtifact | null,
): JobDiscoveryCollectionMethod {
  const forced = existing?.intelligence.overrides.forceMethod ?? null;
  if (forced) {
    return forced;
  }

  if (provider?.apiAvailability === "available") {
    return "api";
  }

  if (routes.some((route) => route.kind === "search")) {
    return "listing_route";
  }

  if (
    routes.some(
      (route) => route.kind === "listing" || route.kind === "collection",
    )
  ) {
    return "careers_page";
  }

  return "fallback_search";
}

const GUIDANCE_NOTE_LABEL_PREFIX_PATTERN =
  /^(navigation note|reliable control|filter note|apply note|detail note):/iu;

const GUIDANCE_TOPIC_STOPWORDS = new Set([
  "a",
  "about",
  "above",
  "across",
  "after",
  "along",
  "an",
  "and",
  "are",
  "around",
  "as",
  "at",
  "be",
  "been",
  "before",
  "being",
  "between",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "during",
  "each",
  "every",
  "for",
  "from",
  "had",
  "has",
  "have",
  "in",
  "inside",
  "into",
  "is",
  "it",
  "its",
  "just",
  "may",
  "might",
  "more",
  "most",
  "need",
  "needs",
  "note",
  "of",
  "on",
  "only",
  "onto",
  "or",
  "other",
  "over",
  "should",
  "some",
  "sometimes",
  "still",
  "such",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "under",
  "until",
  "upon",
  "very",
  "was",
  "were",
  "when",
  "where",
  "which",
  "while",
  "will",
  "with",
  "within",
  "would",
]);

function stemSimplePlural(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.length > 4 && /(?:ches|shes|xes|zes|ses)$/u.test(word)) {
    return word.slice(0, -2);
  }
  if (
    word.length > 3 &&
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is")
  ) {
    return word.slice(0, -1);
  }
  return word;
}

export function extractGuidanceNoteLabel(line: string): string | null {
  const match = GUIDANCE_NOTE_LABEL_PREFIX_PATTERN.exec(line.trim());
  return match ? match[1]!.toLowerCase() : null;
}

export function extractGuidanceTopicTokens(line: string): Set<string> {
  const withoutLabel = line.replace(GUIDANCE_NOTE_LABEL_PREFIX_PATTERN, "");
  const normalized = normalizeText(withoutLabel);
  const tokens = new Set<string>();
  for (const raw of normalized.split(/\s+/u)) {
    if (
      !raw ||
      /^\d+$/u.test(raw) ||
      raw.length < 3 ||
      GUIDANCE_TOPIC_STOPWORDS.has(raw)
    ) {
      continue;
    }
    const stemmed = stemSimplePlural(raw);
    if (stemmed.length >= 3 && !GUIDANCE_TOPIC_STOPWORDS.has(stemmed)) {
      tokens.add(stemmed);
    }
  }
  return tokens;
}

function areLabelsCompatibleForDedup(
  leftLabel: string | null,
  rightLabel: string | null,
): boolean {
  return (
    leftLabel === rightLabel ||
    (leftLabel === null && rightLabel === "navigation note") ||
    (leftLabel === "navigation note" && rightLabel === null)
  );
}

export function areNearDuplicateGuidanceLines(
  earlier: string,
  later: string,
): boolean {
  const leftLabel = extractGuidanceNoteLabel(earlier);
  const rightLabel = extractGuidanceNoteLabel(later);
  if (!areLabelsCompatibleForDedup(leftLabel, rightLabel)) {
    return false;
  }

  const leftNormalized = normalizeText(
    earlier.replace(GUIDANCE_NOTE_LABEL_PREFIX_PATTERN, ""),
  );
  const rightNormalized = normalizeText(
    later.replace(GUIDANCE_NOTE_LABEL_PREFIX_PATTERN, ""),
  );
  if (!leftNormalized || !rightNormalized) {
    return false;
  }
  if (leftNormalized === rightNormalized) {
    return true;
  }

  const leftTokens = extractGuidanceTopicTokens(earlier);
  const rightTokens = extractGuidanceTopicTokens(later);
  if (leftTokens.size === 0 || rightTokens.size === 0) {
    return false;
  }

  let sharedCount = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) {
      sharedCount += 1;
    }
  }
  if (sharedCount < 3) {
    return false;
  }

  const minSize = Math.min(leftTokens.size, rightTokens.size);
  const unionSize = leftTokens.size + rightTokens.size - sharedCount;
  const overlapRatio = sharedCount / minSize;
  const jaccard = sharedCount / unionSize;

  return (
    overlapRatio >= 0.5 ||
    (sharedCount >= 4 && overlapRatio >= 0.4) ||
    (sharedCount >= 3 && overlapRatio >= 0.45 && jaccard >= 0.3)
  );
}

/**
 * Deduplicate near-duplicate guidance or marker lines while preserving order.
 * When an earlier line and a later line describe the same topic, the later
 * wording (for example replay verification over an earlier draft phase) wins.
 */
export function deduplicateTopicLines(lines: readonly string[]): string[] {
  const cleaned = lines
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => normalizeText(line).length > 0);
  const kept: string[] = [];
  for (let index = 0; index < cleaned.length; index += 1) {
    const candidate = cleaned[index]!;
    let supersededByLater = false;
    for (let later = index + 1; later < cleaned.length; later += 1) {
      if (areNearDuplicateGuidanceLines(candidate, cleaned[later]!)) {
        supersededByLater = true;
        break;
      }
    }
    if (!supersededByLater) {
      kept.push(candidate);
    }
  }
  return kept;
}

const APPLY_PATH_NEGATION_PATTERN =
  /\b(?:not|no|never|neither|nor|without|instead of|rather than|doesn t|does not|don t|do not|didn t|did not|isn t|is not|aren t|are not|won t|will not|cannot|can t|non)\b/i;

const ON_SITE_APPLY_PATTERNS: readonly RegExp[] = [
  /\beasy apply\b/gi,
  /\bquick apply\b/gi,
  /\binline (?:apply|application)\b/gi,
  /\bon site (?:\d+ step |multi step )?(?:quick )?(?:apply|application|wizard|form|portal|flow)\b/gi,
  /\bapply on (?:the )?site\b/gi,
  /\bin (?:app|platform|site) (?:apply|application|wizard|form|portal)\b/gi,
  /\bbuilt in (?:apply|application|wizard|form|portal)\b/gi,
  /\bnative (?:apply|application|wizard|form|portal)\b/gi,
  /\bhosted (?:apply|application|wizard|form|portal)\b/gi,
  /\bsame (?:site|host|domain) (?:apply|application|wizard|form|portal)\b/gi,
  /\bstays? on site\b/gi,
  /\b(?:\d+ step|multi step) (?:quick )?(?:apply|application)(?: wizard| form| flow)?\b/gi,
  /\b(?:quick apply|application) wizard\b/gi,
];

const EXTERNAL_APPLY_PATTERNS_GENERAL: readonly RegExp[] = [
  /\bexternal redirect\b/gi,
  /\bemployer redirect\b/gi,
  /\bredirect(?:s|ed|ing)? to (?:an? |the )?(?:company|employer|external|third party|ats)\b/gi,
  /\bcompany site\b/gi,
  /\bemployer s? site\b/gi,
  /\bexternal apply\b/gi,
  /\bexternal site\b/gi,
  /\bexternal ats\b/gi,
  /\bexternal url\b/gi,
  /\boff site\b/gi,
  /\bapply\b[^.;!?\n]{0,40}\bredirect(?:s|ed|ing)?\b/gi,
  /\bredirect(?:s|ed|ing)?\b[^.;!?\n]{0,40}\bapply\b/gi,
];

const EXTERNAL_APPLY_PATTERNS_APPLY_NOTES: readonly RegExp[] = [
  ...EXTERNAL_APPLY_PATTERNS_GENERAL,
  /\bredirect(?:s|ed|ing)?\b/gi,
];

const AUTH_REDIRECT_CLAUSE_PATTERN =
  /\bredirect(?:s|ed|ing)?\s+to\b[^.;!?\n]{0,45}\b(?:sign up|signup|sign in|signin|log in|login|register|registration|auth|account)\b/i;

const AUTH_REQUIREMENT_PATTERNS: readonly RegExp[] = [
  /\b(?:job seeker |candidate |user |site |platform )?account(?:\s+or\s+[^.;!?\n]{1,40})?\s+(?:is\s+)?(?:required|needed|necessary|mandatory)\b/gi,
  /\b(?:requires?|needs?|demands?|must have|gated (?:by|behind)|blocked by|behind)\b[^.;!?\n]{0,40}\b(?:account|sign in|signin|sign up|signup|log in|login|registration|authentication|sso)\b/gi,
  /\b(?:sign in|signin|sign up|signup|log in|login|creating an account|create an account|register(?:ing)?|registration|authentication)\s+(?:is\s+)?(?:required|needed|mandatory|necessary)\b/gi,
  /\b(?:must|have to|need to)\s+(?:sign in|signin|sign up|signup|log in|login|create an account|register|authenticate)\b/gi,
  /\b(?:login|log in|sign in|sign up|auth(?:entication)?|account)\s+(?:wall|gate|required)\b/gi,
  /\b(?:redirects?|sends?\s+(?:you|the user|applicants?)|routes?|leads?|prompts?\s+for)\b[^.;!?\n]{0,45}\b(?:sign up|signup|sign in|signin|log in|login|register|registration)\b/gi,
];

const AUTH_PATH_IN_TEXT_PATTERN =
  /(?:^|[\s(`"'[])\/(?:sign-up|signup|sign-in|signin|log-in|login|register|registration|auth|oauth|account)(?:\/[A-Za-z0-9._~-]+)*/iu;

const CONSENT_MARKER_PATTERN =
  /\bconsent\b|\bcookie(?:yes|bot|s)?\b[^.;!?\n]{0,30}\b(?:banner|modal|popup|dialog|overlay|notice|wall)\b/iu;

const LISTING_MARKER_PATTERN =
  /\b(?:card|cards|listing|listings|result list|results|pagination|load more|infinite scroll|detail (?:page|frame|view)|job (?:link|row|item|card))\b/iu;

const QUESTION_SURFACE_HINT_PATTERN =
  /\b(?:question|questions|screening|questionnaire|form fields?|work authorization|salary expectation|cover letter|motivation|custom prompts?|application steps?|wizard steps?)\b/iu;

const NON_APPLY_GUIDANCE_LABEL_PATTERN =
  /^(?:navigation note|filter note|reliable control|detail note):/iu;

const APPLICATION_SURFACE_CONTEXT_PATTERN =
  /\b(?:apply|application|applicant|candidate|screening|questionnaire|wizard|submit(?:ting|ted|sion)?|cover letter|motivation|intake form)\b/iu;

const NON_APPLY_SURFACE_CONTEXT_PATTERN =
  /\b(?:search (?:box|bar|form|filter|filters|input|results?)|filter (?:form|fields?|panel|sidebar|controls?)|listing (?:cards?|grid|page|results?|list)|pagination|load more|infinite scroll|navigation (?:menu|bar|links?)|nav bar|footer|faq\b|job description|detail page|results page|board index)\b/iu;

function isApplicationQuestionSurfaceHint(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed || NON_APPLY_GUIDANCE_LABEL_PATTERN.test(trimmed)) {
    return false;
  }
  const explicitApplyNote = /^apply note:/iu.test(trimmed);
  const body = stripGuidanceLabelPrefix(trimmed);
  if (!body || !QUESTION_SURFACE_HINT_PATTERN.test(body)) {
    return false;
  }
  const hasApplyContext = APPLICATION_SURFACE_CONTEXT_PATTERN.test(body);
  if (NON_APPLY_SURFACE_CONTEXT_PATTERN.test(body) && !hasApplyContext) {
    return false;
  }
  return explicitApplyNote || hasApplyContext;
}

const RESUME_UPLOAD_HINT_PATTERN =
  /\b(?:resume|cv)\b[^.;!?\n]{0,40}\b(?:upload|attach|file|pdf|docx|dropzone|input|field|import)\b|\b(?:upload|attach)\b[^.;!?\n]{0,40}\b(?:resume|cv)\b/iu;

const TRAILING_PATTERN_PUNCTUATION = /[.,;:!?)\]"']+$/u;

const BROAD_HUB_ROUTE_SEGMENTS = new Set([
  "category",
  "categories",
  "collection",
  "collections",
  "location",
  "locations",
  "company",
  "companies",
  "employer",
  "employers",
  "department",
  "departments",
  "team",
  "teams",
  "tag",
  "tags",
  "skill",
  "skills",
  "topic",
  "topics",
  "hub",
  "hubs",
  "directory",
  "directories",
  "browse",
  "explore",
  "blog",
  "articles",
  "news",
  "help",
  "faq",
  "about",
  "pricing",
  "contact",
  "privacy",
  "terms",
  "remote-jobs",
]);

const BROAD_LISTING_LEAF_SEGMENTS = new Set([
  "remote",
  "remote-jobs",
  "hybrid",
  "onsite",
  "all",
  "featured",
  "latest",
  "recent",
  "new",
  "trending",
  "popular",
  "browse",
  "categories",
  "category",
  "locations",
  "location",
  "companies",
  "company",
  "departments",
  "department",
  "teams",
  "team",
  "tags",
  "tag",
  "skills",
  "skill",
  "collections",
  "collection",
  "search",
  "filter",
  "filters",
  "results",
]);

const BROAD_FACET_PLACEHOLDERS = new Set([
  "category",
  "categories",
  "location",
  "locations",
  "country",
  "city",
  "region",
  "tag",
  "tags",
  "skill",
  "skills",
  "department",
  "team",
  "company",
  "company-slug",
  "employer",
  "page",
  "filter",
  "query",
  "locale",
  "lang",
  "language",
  "topic",
  "collection",
  "hub",
]);

const JOB_DETAIL_NAMESPACE_SEGMENTS = new Set([
  "job",
  "jobs",
  "opening",
  "openings",
  "position",
  "positions",
  "role",
  "roles",
  "vacancy",
  "vacancies",
  "offer",
  "offers",
  "posting",
  "postings",
  "listing",
  "listings",
  "career",
  "careers",
  "at",
  "view",
  "detail",
  "details",
]);

const STATIC_DETAIL_SUBSEGMENTS = new Set([
  "view",
  "detail",
  "details",
  "job",
  "jobs",
  "listing",
  "listings",
  "posting",
  "postings",
  "opening",
  "openings",
  "position",
  "positions",
  "role",
  "roles",
  "vacancy",
  "vacancies",
  "en",
  "de",
  "fr",
  "es",
  "pt",
  "us",
  "eu",
  "uk",
]);

function hasAffirmativeApplyMatch(
  lines: readonly string[],
  patterns: readonly RegExp[],
  options: { ignoreAuthOnlyRedirects?: boolean } = {},
): boolean {
  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }

    const clauses = line.split(/[,.;!?\n]+/);
    for (const rawClause of clauses) {
      const clause = normalizeText(rawClause);
      if (!clause) {
        continue;
      }

      if (
        options.ignoreAuthOnlyRedirects &&
        AUTH_REDIRECT_CLAUSE_PATTERN.test(clause) &&
        !/\b(?:company|employer|external|third party|ats|off site)\b/i.test(
          clause,
        )
      ) {
        continue;
      }

      for (const pattern of patterns) {
        pattern.lastIndex = 0;
        let match = pattern.exec(clause);
        while (match) {
          const prefix = clause.slice(0, match.index);
          const localPrefix =
            prefix
              .split(/\b(?:and|but|however|while|whereas)\b/i)
              .at(-1) ?? prefix;
          if (
            !APPLY_PATH_NEGATION_PATTERN.test(localPrefix) &&
            !APPLY_PATH_NEGATION_PATTERN.test(match[0])
          ) {
            return true;
          }
          match = pattern.exec(clause);
        }
      }
    }
  }

  return false;
}

function lineReportsAuthRequirement(
  line: string,
  includeApplyAuthPaths: boolean,
): boolean {
  if (hasAffirmativeApplyMatch([line], AUTH_REQUIREMENT_PATTERNS)) {
    return true;
  }
  if (includeApplyAuthPaths && AUTH_PATH_IN_TEXT_PATTERN.test(line)) {
    const normalized = normalizeText(line);
    if (!APPLY_PATH_NEGATION_PATTERN.test(normalized)) {
      return true;
    }
  }
  return false;
}

function classifyApplyPathLines(
  lines: readonly string[],
  allowBareRedirect: boolean,
): "easy_apply" | "external_redirect" | null {
  if (lines.length === 0) {
    return null;
  }

  if (hasAffirmativeApplyMatch(lines, ON_SITE_APPLY_PATTERNS)) {
    return "easy_apply";
  }

  if (
    hasAffirmativeApplyMatch(
      lines,
      allowBareRedirect
        ? EXTERNAL_APPLY_PATTERNS_APPLY_NOTES
        : EXTERNAL_APPLY_PATTERNS_GENERAL,
      { ignoreAuthOnlyRedirects: true },
    )
  ) {
    return "external_redirect";
  }

  return null;
}

function inferApplyPath(
  attempts: readonly SourceDebugWorkerAttempt[],
  existing: SourceInstructionArtifact | null,
) {
  const succeededReplayAttempts = attempts.filter(
    (attempt) =>
      attempt.phase === "replay_verification" &&
      attempt.outcome === "succeeded",
  );
  const replayApplyNotes = [...succeededReplayAttempts]
    .reverse()
    .flatMap((attempt) =>
      attempt.confirmedFacts.filter((fact) => /^apply note:/i.test(fact)),
    );
  const structuredApplyLines = [...attempts].reverse().flatMap((attempt) => [
    ...attempt.confirmedFacts.filter((fact) => /^apply note:/i.test(fact)),
    ...(attempt.phase === "apply_path_validation"
      ? [attempt.resultSummary, ...attempt.confirmedFacts]
      : []),
  ]);

  // Preserve an explicitly confirmed on-site apply / Quick Apply wizard as
  // "easy_apply" even when authMarkers also report an account requirement;
  // downstream apply needs BOTH facts. Sign-up-only walls without an observed
  // on-site or external path still classify as null -> "unknown".
  const fromReplayApplyNotes = classifyApplyPathLines(replayApplyNotes, true);
  if (fromReplayApplyNotes) {
    return fromReplayApplyNotes;
  }

  const fromStructuredApply = classifyApplyPathLines(structuredApplyLines, true);
  if (fromStructuredApply) {
    return fromStructuredApply;
  }

  const generalAttemptLines = [...attempts].reverse().flatMap((attempt) => [
    ...attempt.confirmedFacts.filter((fact) => !/^apply note:/i.test(fact)),
    attempt.resultSummary,
    ...attempt.visualEvidence.map((visual) => visual.summary),
  ]);
  const fromGeneralAttempts = classifyApplyPathLines(
    generalAttemptLines,
    false,
  );
  if (fromGeneralAttempts) {
    return fromGeneralAttempts;
  }

  const fromExistingGuidance = classifyApplyPathLines(
    existing?.applyGuidance ?? [],
    true,
  );
  if (fromExistingGuidance) {
    return fromExistingGuidance;
  }

  const priorApplyPath = existing?.intelligence.apply.applyPath;
  if (priorApplyPath && priorApplyPath !== "unknown") {
    return priorApplyPath;
  }

  return "unknown" as const;
}

function cleanDetailSegmentToken(raw: string): string {
  return raw.trim().replace(TRAILING_PATTERN_PUNCTUATION, "").trim();
}

function isBroadHubOrCategoryPath(segments: readonly string[]): boolean {
  if (segments.length === 0) {
    return true;
  }
  const lower = segments.map((segment) => segment.toLowerCase());
  const first = lower[0]!;
  // A 2-segment path under a hub/category/editorial namespace (e.g. /categories/{slug},
  // /locations/{slug}, /companies/{slug}, /blog/{slug}) is a directory or hub page,
  // whereas deeper paths containing a job-detail segment (e.g. /companies/{slug}/jobs/{id})
  // are valid job detail patterns.
  if (segments.length === 2 && BROAD_HUB_ROUTE_SEGMENTS.has(first)) {
    return true;
  }
  if (
    segments.length >= 2 &&
    BROAD_HUB_ROUTE_SEGMENTS.has(first) &&
    !lower.slice(1).some((segment) => JOB_DETAIL_NAMESPACE_SEGMENTS.has(segment))
  ) {
    return true;
  }
  // A path like /jobs/category/{slug} or /jobs/location/{slug} is a filtered listing hub.
  const hasHubMidSegment = lower
    .slice(1, -1)
    .some((segment) => BROAD_HUB_ROUTE_SEGMENTS.has(segment));
  if (
    hasHubMidSegment &&
    !lower.slice(2).some((segment) => JOB_DETAIL_NAMESPACE_SEGMENTS.has(segment))
  ) {
    return true;
  }
  return false;
}

function isBroadFacetOnlyDetailPattern(pattern: string): boolean {
  const segments = pattern.split("/").filter(Boolean);
  if (segments.length !== 2) {
    return false;
  }
  const leaf = segments[1]!;
  if (!/^\{[^{}]+\}$/u.test(leaf)) {
    return false;
  }
  const placeholderName = leaf.slice(1, -1).trim().toLowerCase();
  return BROAD_FACET_PLACEHOLDERS.has(placeholderName);
}

function normalizeDetailPatternPath(rawPath: string): string | null {
  const cleaned = rawPath
    .trim()
    .split(/[?#]/u)[0]!
    .replace(TRAILING_PATTERN_PUNCTUATION, "")
    .replace(/\/+$/u, "")
    .replace(TRAILING_PATTERN_PUNCTUATION, "");
  if (!cleaned.startsWith("/") || cleaned === "/") {
    return null;
  }
  const normalizedSegments: string[] = [];
  for (const rawSegment of cleaned.split("/").filter(Boolean)) {
    const segment = cleanDetailSegmentToken(rawSegment);
    if (!segment) {
      continue;
    }
    if (/^<[^<>]+>$/u.test(segment)) {
      const inner = cleanDetailSegmentToken(segment.slice(1, -1));
      if (!inner) return null;
      normalizedSegments.push(`{${inner}}`);
      continue;
    }
    if (/^\{[^{}]+\}$/u.test(segment)) {
      const inner = cleanDetailSegmentToken(segment.slice(1, -1));
      if (!inner) return null;
      normalizedSegments.push(`{${inner}}`);
      continue;
    }
    if (/^:[A-Za-z0-9._-]+$/u.test(segment)) {
      const inner = cleanDetailSegmentToken(segment.slice(1));
      if (!inner) return null;
      normalizedSegments.push(`{${inner}}`);
      continue;
    }
    normalizedSegments.push(segment);
  }
  if (normalizedSegments.length < 2) {
    return null;
  }
  const normalizedPath = `/${normalizedSegments.join("/")}`;
  const lowerPath = normalizedPath.toLowerCase();
  if (
    isAuthOrAccountRoutePath(lowerPath) ||
    isApplicationRoutePath(lowerPath) ||
    /(^|\/)(?:404|not-found|search|filter|filters|api)(?:\/|$)/u.test(
      lowerPath,
    ) ||
    /\.(?:json|xml|rss|txt|css|js|png|jpg|svg)$/iu.test(lowerPath) ||
    isBroadHubOrCategoryPath(normalizedSegments)
  ) {
    return null;
  }
  return normalizedPath;
}

function detailPatternShapeKey(pattern: string): string {
  return pattern
    .replace(/\/+$/u, "")
    .split("/")
    .filter(Boolean)
    .map((segment) =>
      /^\{[^{}]+\}$/u.test(segment) ? "*" : segment.toLowerCase(),
    )
    .join("/");
}

function generalizeConcreteDetailPathname(pathname: string): string | null {
  const cleanedPathname = pathname
    .trim()
    .replace(TRAILING_PATTERN_PUNCTUATION, "")
    .replace(/\/+$/u, "");
  const segments = cleanedPathname.split("/").filter(Boolean);
  if (segments.length < 2) {
    return null;
  }
  const lowerPath = cleanedPathname.toLowerCase();
  const leafLower = segments.at(-1)?.toLowerCase() ?? "";
  if (
    isAuthOrAccountRoutePath(lowerPath) ||
    isApplicationRoutePath(lowerPath) ||
    /(^|\/)(?:404|not-found|search|filter|filters|api)(?:\/|$)/u.test(
      lowerPath,
    ) ||
    /\.(?:json|xml|rss|txt|css|js|png|jpg|svg)$/iu.test(lowerPath) ||
    BROAD_LISTING_LEAF_SEGMENTS.has(leafLower) ||
    isBroadHubOrCategoryPath(segments)
  ) {
    return null;
  }
  let hasDynamic = false;
  const generalized = segments.map((segment, index) => {
    const lower = segment.toLowerCase();
    const isNumericOrUuid =
      /^\d+$/u.test(segment) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(
        segment,
      ) ||
      /^[0-9a-f]{8,}$/iu.test(segment);
    if (isNumericOrUuid) {
      hasDynamic = true;
      return "{id}";
    }
    if (index === 0 || STATIC_DETAIL_SUBSEGMENTS.has(lower)) {
      return segment;
    }
    hasDynamic = true;
    return "{slug}";
  });
  return hasDynamic ? `/${generalized.join("/")}` : null;
}

function extractDetailRoutePatterns(input: {
  target: JobDiscoveryTarget;
  attempts: readonly SourceDebugWorkerAttempt[];
  currentArtifact: SourceInstructionArtifact | null;
}): SourceIntelligenceArtifact["collection"]["detailRoutePatterns"] {
  const anchorUrl = tryParseUrl(input.target.startingUrl);
  const byShape = new Map<
    string,
    {
      pattern: string;
      label: string;
      confidence: number;
      explicit: boolean;
      fromDetailPhase: boolean;
    }
  >();

  const register = (
    pattern: string,
    label: string,
    confidence: number,
    explicit: boolean,
    fromDetailPhase: boolean,
  ) => {
    const shape = detailPatternShapeKey(pattern);
    if (!shape) {
      return;
    }
    const existing = byShape.get(shape);
    if (!existing) {
      byShape.set(shape, {
        pattern,
        label,
        confidence,
        explicit,
        fromDetailPhase,
      });
      return;
    }
    if (explicit && !existing.explicit) {
      byShape.set(shape, {
        pattern,
        label,
        confidence,
        explicit,
        fromDetailPhase: existing.fromDetailPhase || fromDetailPhase,
      });
    } else if (fromDetailPhase && !existing.fromDetailPhase) {
      existing.fromDetailPhase = true;
    }
  };

  // 1. Explicit templated detail routes mentioned in confirmedFacts / summaries.
  for (const attempt of input.attempts) {
    const isDetailPhase = attempt.phase === "job_detail_validation";
    const lines = [attempt.resultSummary, ...attempt.confirmedFacts];
    for (const line of lines) {
      const normalizedLine = normalizeText(line);
      if (
        !normalizedLine ||
        normalizedLine.includes("returns 404") ||
        normalizedLine.includes("broken route") ||
        normalizedLine.includes("not a working")
      ) {
        continue;
      }

      // Raw absolute same-host URLs (preserved before URL percent-encoding).
      for (const match of line.matchAll(
        /https?:\/\/([A-Za-z0-9.-]+(?::\d+)?)(\/[^\s)\]>"']+)/giu,
      )) {
        const host = match[1]?.split(":")[0]?.toLowerCase() ?? "";
        const rawPath = match[2] ?? "";
        if (anchorUrl && host !== anchorUrl.hostname.toLowerCase()) {
          continue;
        }
        if (!/[<>{}]|\/:[A-Za-z0-9._-]+/u.test(rawPath)) {
          continue;
        }
        const cleanedRaw = rawPath.replace(TRAILING_PATTERN_PUNCTUATION, "");
        const pattern = normalizeDetailPatternPath(cleanedRaw);
        if (pattern) {
          register(
            pattern,
            "Observed detail route pattern",
            0.9,
            true,
            isDetailPhase,
          );
        }
      }

      // Relative templated path patterns such as /at/<company-slug>/<job-slug> or /jobs/{id}.
      for (const match of line.matchAll(
        /(?:^|[\s(`"'[])(\/(?:[A-Za-z0-9._~-]+|<[A-Za-z0-9._-]+>|\{[A-Za-z0-9._-]+\}|:[A-Za-z0-9._-]+)(?:\/(?:[A-Za-z0-9._~-]+|<[A-Za-z0-9._-]+>|\{[A-Za-z0-9._-]+\}|:[A-Za-z0-9._-]+))+)/gu,
      )) {
        const rawPath = (match[1] ?? "").replace(
          TRAILING_PATTERN_PUNCTUATION,
          "",
        );
        if (!/[<>{}]|\/:[A-Za-z0-9._-]+/u.test(rawPath)) {
          continue;
        }
        const pattern = normalizeDetailPatternPath(rawPath);
        if (pattern) {
          register(
            pattern,
            "Observed detail route pattern",
            0.9,
            true,
            isDetailPhase,
          );
        }
      }
    }
  }

  // 2. Concrete observed detail URLs in routeSignals and confirmedFacts.
  const detailPhases = new Set([
    "job_detail_validation",
    "apply_path_validation",
    "replay_verification",
  ]);
  for (const attempt of input.attempts) {
    const isDetailPhase = attempt.phase === "job_detail_validation";
    const urls = extractSameHostUrls(input.target, [
      ...(attempt.phaseEvidence?.routeSignals ?? []),
      ...attempt.confirmedFacts,
    ]);
    for (const url of urls) {
      if (url === input.target.startingUrl) {
        continue;
      }
      const parsed = tryParseUrl(url);
      if (!parsed) {
        continue;
      }
      const pathname = decodeRoutePathname(parsed.pathname);
      if (
        isBrokenOrTemplatedRoutePath(pathname, parsed.search) ||
        isAuthOrAccountRoutePath(pathname) ||
        isApplicationRoutePath(pathname)
      ) {
        continue;
      }
      const kind = inferRouteKind(url);
      const segments = pathname.split("/").filter(Boolean);
      const leaf = segments.at(-1) ?? "";
      const hasDynamicLeaf =
        /^\d+$/u.test(leaf) || leaf.includes("-") || leaf.includes("_");
      const looksLikeDynamicDetail =
        kind === "detail" ||
        (isDetailPhase &&
          segments.length >= 2 &&
          hasDynamicLeaf &&
          kind !== "search" &&
          kind !== "apply") ||
        (detailPhases.has(attempt.phase) &&
          kind === "anchor" &&
          segments.length >= 2 &&
          hasDynamicLeaf);
      if (!looksLikeDynamicDetail) {
        continue;
      }
      const pattern = generalizeConcreteDetailPathname(parsed.pathname);
      if (pattern) {
        register(
          pattern,
          "Observed detail URL pattern",
          0.82,
          false,
          isDetailPhase,
        );
      }
    }
  }

  // 3. Retain non-redundant existing detail route patterns (re-normalized so
  // legacy trailing punctuation or hub routes are cleaned on re-check).
  for (const existing of input.currentArtifact?.intelligence.collection
    .detailRoutePatterns ?? []) {
    const normalized = normalizeDetailPatternPath(existing.pattern);
    if (normalized) {
      register(
        normalized,
        existing.label,
        existing.confidence,
        false,
        false,
      );
    }
  }

  const entries = [...byShape.entries()];
  const shapeSegmentsByKey = new Map(
    entries.map(([shape]) => [shape, shape.split("/")]),
  );
  const isStrictPrefixOfAnother = (shape: string): boolean => {
    const segments = shapeSegmentsByKey.get(shape) ?? [];
    if (segments.length === 0) return false;
    for (const [otherShape, otherSegments] of shapeSegmentsByKey) {
      if (otherShape === shape || otherSegments.length <= segments.length) {
        continue;
      }
      if (segments.every((segment, index) => segment === otherSegments[index])) {
        return true;
      }
    }
    return false;
  };
  const withoutPrefixes = entries.filter(
    ([shape]) => !isStrictPrefixOfAnother(shape),
  );

  const isSpecificPattern = (entry: {
    pattern: string;
    explicit: boolean;
    fromDetailPhase: boolean;
  }): boolean => {
    if (isBroadFacetOnlyDetailPattern(entry.pattern)) {
      return false;
    }
    const segments = entry.pattern.split("/").filter(Boolean);
    return (
      entry.explicit ||
      entry.fromDetailPhase ||
      segments.length >= 3 ||
      segments.includes("{id}")
    );
  };
  const hasSpecificDetailPattern = withoutPrefixes.some(([, entry]) =>
    isSpecificPattern(entry),
  );
  const filtered = hasSpecificDetailPattern
    ? withoutPrefixes.filter(([, entry]) => {
        if (isBroadFacetOnlyDetailPattern(entry.pattern)) {
          return false;
        }
        const segments = entry.pattern.split("/").filter(Boolean);
        // When specific detail patterns exist (e.g. /at/{company}/{slug} or /jobs/{id}),
        // drop broad non-explicit 2-segment /{prefix}/{slug} patterns inferred outside
        // detail validation (commonly listing/category/hub pages under /jobs/...).
        if (
          !entry.explicit &&
          !entry.fromDetailPhase &&
          segments.length === 2 &&
          segments[1] === "{slug}"
        ) {
          return false;
        }
        return true;
      })
    : withoutPrefixes;

  return filtered.map(([, { pattern, label, confidence }]) => ({
    pattern,
    label,
    confidence,
  }));
}

function stripGuidanceLabelPrefix(line: string): string {
  return line.replace(GUIDANCE_NOTE_LABEL_PREFIX_PATTERN, "").trim();
}

function matchesObservedDetailPattern(
  pathname: string,
  detailRoutePatterns: readonly { pattern: string }[],
): boolean {
  const pathSegments = pathname
    .replace(/\/+$/u, "")
    .split("/")
    .filter(Boolean);
  if (pathSegments.length < 2) {
    return false;
  }
  return detailRoutePatterns.some(({ pattern }) => {
    const patternSegments = pattern
      .replace(/\/+$/u, "")
      .split("/")
      .filter(Boolean);
    if (patternSegments.length !== pathSegments.length) {
      return false;
    }
    return patternSegments.every(
      (segment, index) =>
        /^\{[^{}]+\}$/u.test(segment) ||
        segment.toLowerCase() === pathSegments[index]!.toLowerCase(),
    );
  });
}

function inferObservedRouteKindFromContext(input: {
  url: string;
  targetStartingUrl: string;
  attemptPhase?: SourceDebugWorkerAttempt["phase"];
  contextLine?: string;
  existingRouteKinds: ReadonlyMap<string, ReusableRouteKind>;
  detailRoutePatterns: readonly { pattern: string }[];
}): ReusableRouteKind | null {
  const parsed = tryParseUrl(input.url);
  if (!parsed) {
    return null;
  }
  const pathname = decodeRoutePathname(parsed.pathname);
  if (
    input.url !== input.targetStartingUrl &&
    matchesObservedDetailPattern(pathname, input.detailRoutePatterns)
  ) {
    return "detail";
  }

  const existingKind = input.existingRouteKinds.get(input.url);
  if (existingKind && existingKind !== "anchor") {
    return existingKind;
  }

  const contextLine = input.contextLine?.trim() ?? "";
  if (contextLine) {
    if (
      input.url !== input.targetStartingUrl &&
      (/^(?:detail note):/iu.test(contextLine) ||
        /\b(?:job detail|detail page|detail route|detail url|posting page|vacancy page)\b/iu.test(
          contextLine,
        ))
    ) {
      return "detail";
    }
    if (
      /^filter note:/iu.test(contextLine) ||
      /\b(?:search (?:route|page|endpoint|url)|filter(?:ed)? (?:route|page|url|results))\b/iu.test(
        contextLine,
      )
    ) {
      return "search";
    }
    if (
      /\b(?:start(?:ing)? (?:future )?discovery|listing (?:route|page|url)|jobs? index|careers? page|board index)\b/iu.test(
        contextLine,
      )
    ) {
      return "listing";
    }
    if (
      /^apply note:/iu.test(contextLine) ||
      /\b(?:apply (?:route|page|url|form|wizard))\b/iu.test(contextLine)
    ) {
      return "apply";
    }
  }

  if (input.url !== input.targetStartingUrl && input.attemptPhase) {
    const segments = pathname.split("/").filter(Boolean);
    const leaf = segments.at(-1) ?? "";
    if (
      input.attemptPhase === "job_detail_validation" &&
      segments.length >= 2 &&
      !isAuthOrAccountRoutePath(pathname) &&
      !isApplicationRoutePath(pathname) &&
      (/^\d+$/u.test(leaf) || leaf.includes("-") || leaf.includes("_"))
    ) {
      return "detail";
    }
    if (
      input.attemptPhase === "search_filter_probe" &&
      parsed.search.length > 1
    ) {
      return "search";
    }
  }

  return null;
}

const MAX_CONCISE_CONTROL_NAME_CHARS = 80;
const CONTROL_ROLE_PREFIX_PATTERN =
  /^(button|input|combobox|checkbox|radio|select|dropdown|toggle|switch|tab|link|textbox|searchbox|listbox|menu|menuitem)\s*:\s*(.+)$/iu;
const CONTROL_ROLE_SUFFIX_PATTERN =
  /^(.+?)\s+(button|input|combobox|checkbox|radio|select|dropdown|toggle|switch|tab|link|textbox|searchbox|listbox|filter|field|control)$/iu;
const CONTROL_ACTION_VERB_SPLIT_PATTERN =
  /\s+(?:filters?|updates?|opens?|triggers?|fetches?|loads?|submits?|allows?|works?|requires?|applies?|clears?|resets?|sorts?|navigates?|redirects?|displays?|shows?|renders?|uses?|is|are|can|will|should)\b/iu;

function trimConciseControlLabel(raw: string): string | null {
  const cleaned = raw
    .replace(/\([^)]*[#.[][^)]*\)/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/^[\s"'`•-]+|[\s"'`.,;:!?-]+$/gu, "")
    .trim();
  if (
    cleaned.length < 2 ||
    cleaned.length > MAX_CONCISE_CONTROL_NAME_CHARS ||
    /^https?:\/\//iu.test(cleaned) ||
    cleaned.startsWith("/") ||
    /[.!?]\s+\S/u.test(cleaned)
  ) {
    return null;
  }
  return cleaned;
}

function extractConciseControlNames(
  attempts: readonly SourceDebugWorkerAttempt[],
): string[] {
  const rawEntries = attempts.flatMap((attempt) => [
    ...(attempt.phaseEvidence?.visibleControls ?? []),
    ...attempt.confirmedFacts
      .filter((fact) => /^reliable control:/i.test(fact))
      .map(stripGuidanceLabelPrefix),
  ]);

  const names: string[] = [];
  const seen = new Set<string>();
  const pushName = (candidate: string | null) => {
    if (!candidate) {
      return;
    }
    const key = candidate.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    names.push(candidate);
  };

  for (const entry of rawEntries) {
    const normalized = entry.replace(/\s+/gu, " ").trim();
    if (!normalized) {
      continue;
    }

    const typedMatch = CONTROL_ROLE_PREFIX_PATTERN.exec(normalized);
    if (typedMatch) {
      pushName(trimConciseControlLabel(typedMatch[2] ?? ""));
      continue;
    }

    const quotedLabels = [...normalized.matchAll(/["']([^"']{2,60})["']/gu)]
      .map((match) => match[1]?.trim() ?? "")
      .filter(
        (label) =>
          Boolean(label) &&
          !/^(?:https?:\/\/|\/|[.#[])/iu.test(label) &&
          !/[={};]/u.test(label),
      );
    const hasSentenceProse =
      normalized.length > MAX_CONCISE_CONTROL_NAME_CHARS ||
      /[.!?]\s+\S/u.test(normalized) ||
      /[;—]| - /u.test(normalized) ||
      CONTROL_ACTION_VERB_SPLIT_PATTERN.test(normalized);

    if (!hasSentenceProse) {
      pushName(trimConciseControlLabel(normalized));
      continue;
    }

    let extractedAny = false;
    for (const label of quotedLabels) {
      const concise = trimConciseControlLabel(label);
      if (concise) {
        pushName(concise);
        extractedAny = true;
      }
    }

    const leadClause = normalized.split(/[;.\n—]| - /u)[0]?.trim() ?? "";
    const subjectPart = leadClause
      .split(CONTROL_ACTION_VERB_SPLIT_PATTERN)[0]
      ?.replace(/^(?:use|click|select|toggle|open|type in|enter)\s+(?:the\s+)?/iu, "")
      .trim();
    if (subjectPart && subjectPart.length <= MAX_CONCISE_CONTROL_NAME_CHARS) {
      const parts = subjectPart
        .split(/\s+and\s+/iu)
        .map((part) => part.trim())
        .filter(Boolean);
      if (
        parts.length > 1 &&
        parts.every((part) => CONTROL_ROLE_SUFFIX_PATTERN.test(part))
      ) {
        for (const part of parts) {
          const concise = trimConciseControlLabel(part);
          if (concise) {
            pushName(concise);
            extractedAny = true;
          }
        }
      } else if (!extractedAny || CONTROL_ROLE_SUFFIX_PATTERN.test(subjectPart)) {
        const concise = trimConciseControlLabel(subjectPart);
        if (concise) {
          pushName(concise);
        }
      }
    }
  }

  return names;
}

function extractSelectorFingerprints(input: {
  attempts: readonly SourceDebugWorkerAttempt[];
  stableControlNames: readonly string[];
  detailRoutePatterns: readonly { pattern: string }[];
  startingRoutes: readonly { url: string; kind: ReusableRouteKind }[];
  targetStartingUrl: string;
}): string[] {
  const fingerprints: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    const cleaned = raw?.replace(/\s+/gu, " ").trim() ?? "";
    if (!cleaned || cleaned.length > 100) {
      return;
    }
    const key = cleaned.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    fingerprints.push(cleaned);
  };

  const inspectLines = input.attempts.flatMap((attempt) => [
    ...(attempt.phaseEvidence?.visibleControls ?? []),
    ...attempt.confirmedFacts,
  ]);

  for (const rawLine of inspectLines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    // 1. Explicit typed control fingerprints such as `button:Show all`.
    const typedMatch = CONTROL_ROLE_PREFIX_PATTERN.exec(line);
    if (typedMatch) {
      const role = typedMatch[1]!.toLowerCase();
      const label = trimConciseControlLabel(typedMatch[2] ?? "");
      if (label) {
        push(`${role}:${label}`);
      }
    }

    // 2. Concrete CSS / DOM / ARIA attribute selectors (e.g. `[data-testid="job-card"]`, `button[aria-label="Apply"]`).
    for (const match of line.matchAll(
      /(?:[a-z][a-z0-9-]*)?\[(?:data-[a-z0-9-]+|aria-[a-z0-9-]+|role|name|type|id|placeholder)(?:[~|^$*]?=(?:"[^"\n]{1,60}"|'[^'\n]{1,60}'|[^\s\]"'`]{1,60}))?\]/giu,
    )) {
      push(match[0]);
    }

    // 3. Explicit ARIA/test-id attribute assignments like `role="combobox"` or `aria-label="Location"`.
    for (const match of line.matchAll(
      /\b(?:role|aria-label|data-testid|data-test|data-cy)=(?:"[^"\n]{1,60}"|'[^'\n]{1,60}')/giu,
    )) {
      push(match[0]);
    }

    // 4. ID selectors in explicit selector contexts (parens, backticks, or tag#id).
    for (const match of line.matchAll(
      /(?:^|[\s(`])((?:[a-z][a-z0-9-]*)?#[a-z][a-z0-9_-]{1,50})(?=$|[\s)`.,;:])/giu,
    )) {
      push(match[1]);
    }

    // 5. Backtick-quoted class or compound selectors like `.job-card` or `input.search-field`.
    for (const match of line.matchAll(
      /`((?:[a-z][a-z0-9-]*)?\.[a-z][a-z0-9_-]{1,50}(?:\.[a-z][a-z0-9_-]{1,50})*)`/giu,
    )) {
      push(match[1]);
    }

    // 6. Explicit API / JSON endpoint paths mentioned in search/filter facts.
    for (const match of line.matchAll(
      /(?:^|[\s(`"'[])(\/[a-z0-9._~/-]*\.(?:json|xml|rss)(?:\?[a-z0-9._~=&%-]+)?)/giu,
    )) {
      push(`route:${match[1]}`);
    }
  }

  // 7. Concise typed control-role fingerprints derived from stableControlNames.
  for (const control of input.stableControlNames) {
    const roleMatch = CONTROL_ROLE_SUFFIX_PATTERN.exec(control);
    if (roleMatch) {
      const label = roleMatch[1]!.trim();
      const role = roleMatch[2]!.toLowerCase();
      if (label.length >= 2) {
        push(`${role}:${label}`);
      }
    }
  }

  // 8. Observed detail and non-root starting/search route fingerprints.
  for (const detailPattern of input.detailRoutePatterns) {
    push(`route:${detailPattern.pattern}`);
  }
  const startingParsed = tryParseUrl(input.targetStartingUrl);
  for (const route of input.startingRoutes) {
    if (route.url === input.targetStartingUrl && route.kind === "anchor") {
      continue;
    }
    const parsed = tryParseUrl(route.url);
    if (!parsed) {
      continue;
    }
    if (
      startingParsed &&
      parsed.pathname === startingParsed.pathname &&
      !parsed.search
    ) {
      continue;
    }
    if (parsed.pathname !== "/" || parsed.search) {
      push(`route:${parsed.pathname}${parsed.search}`);
    }
  }

  return fingerprints;
}

const DETAIL_GUIDANCE_OBSERVATION_PATTERN =
  /\b(?:detail (?:page|view|url|route|frame|content|section|pane|pattern)|job detail|job description|child frame|injected frame|iframe|canonical (?:url|link)|\/<[^<>]+>|\/\{[^{}]+\})\b/iu;

export function buildDetailGuidanceFromEvidence(input: {
  attempts: readonly SourceDebugWorkerAttempt[];
  intelligence: Pick<SourceIntelligenceArtifact, "collection">;
  explicitDetailGuidance?: readonly string[];
}): string[] {
  const orderedAttempts = [
    ...input.attempts.filter(
      (attempt) => attempt.phase !== "replay_verification",
    ),
    ...input.attempts.filter(
      (attempt) => attempt.phase === "replay_verification",
    ),
  ];

  const detailLines: string[] = [...(input.explicitDetailGuidance ?? [])];

  for (const attempt of orderedAttempts) {
    const isDetailPhase = attempt.phase === "job_detail_validation";
    const candidates = [
      ...(isDetailPhase ? [attempt.resultSummary] : []),
      ...attempt.confirmedFacts,
    ];
    for (const rawLine of candidates) {
      const line = rawLine.trim();
      if (!line || isSourceDebugRunDiagnostic(line, attempt)) {
        continue;
      }
      if (/^(?:apply note|reliable control|filter note):/iu.test(line)) {
        continue;
      }
      if (
        isDetailPhase ||
        /^detail note:/iu.test(line) ||
        DETAIL_GUIDANCE_OBSERVATION_PATTERN.test(line)
      ) {
        detailLines.push(line);
      }
    }
  }

  const patterns = input.intelligence.collection.detailRoutePatterns.map(
    (entry) => entry.pattern,
  );
  if (patterns.length > 0) {
    const joined = detailLines.join(" ").toLowerCase();
    const missingPatterns = patterns.filter((pattern) => {
      const normalizedPattern = pattern.toLowerCase();
      const angleVariant = normalizedPattern.replace(/\{([^{}]+)\}/gu, "<$1>");
      return (
        !joined.includes(normalizedPattern) && !joined.includes(angleVariant)
      );
    });
    if (missingPatterns.length > 0) {
      detailLines.push(
        `Detail note: Job detail pages follow observed route ${missingPatterns.length === 1 ? "pattern" : "patterns"} ${missingPatterns.join(", ")}.`,
      );
    }
  }

  return deduplicateTopicLines(detailLines);
}

export function buildSourceIntelligenceArtifact(input: {
  target: JobDiscoveryTarget;
  attempts: readonly SourceDebugWorkerAttempt[];
  currentArtifact: SourceInstructionArtifact | null;
  verification?: SourceInstructionArtifact["verification"];
  missingProviderApiUrl?: string;
}) {
  const orderedAttempts = [
    ...input.attempts.filter(
      (attempt) => attempt.phase !== "replay_verification",
    ),
    ...input.attempts.filter(
      (attempt) => attempt.phase === "replay_verification",
    ),
  ].map((attempt) => ({
    ...attempt,
    resultSummary: isSourceDebugRunDiagnostic(attempt.resultSummary, attempt)
      ? ""
      : attempt.resultSummary,
    confirmedFacts: attempt.confirmedFacts.filter(
      (line) => !isSourceDebugRunDiagnostic(line, attempt),
    ),
  }));
  const detailRoutePatterns = extractDetailRoutePatterns({
    target: input.target,
    attempts: orderedAttempts,
    currentArtifact: input.currentArtifact,
  });
  const routeLines = orderedAttempts.flatMap((attempt) => [
    ...attempt.confirmedFacts,
    ...(attempt.phaseEvidence?.routeSignals ?? []),
  ]);
  const discoveredUrls = extractSameHostUrls(input.target, routeLines);
  const anchorUrl = tryParseUrl(input.target.startingUrl);
  const detectedProvider = detectProvider(input.target, discoveredUrls);
  const knownProvider =
    input.currentArtifact?.intelligence.provider ?? detectedProvider;
  const provider =
    detectedProvider &&
    input.missingProviderApiUrl === detectedProvider.publicApiUrlTemplate
      ? { ...detectedProvider, apiAvailability: "unavailable" as const }
      : knownProvider;
  const apiUnavailable = provider?.apiAvailability === "unavailable";
  const passedReplayAttempt = orderedAttempts.findLast(
    (attempt) =>
      attempt.phase === "replay_verification" &&
      attempt.outcome === "succeeded",
  );

  // A page that supplied postings can be reused even if the browser followed
  // a link or redirect to a different host. URLs mentioned in prose still
  // follow the existing same-host route rules.
  const observedListingUrls = apiUnavailable
    ? [
        ...(passedReplayAttempt?.phaseEvidence?.listingPageUrls ?? []),
        ...orderedAttempts.flatMap((attempt) =>
          attempt.outcome === "succeeded"
            ? (attempt.phaseEvidence?.listingPageUrls ?? [])
            : [],
        ),
      ]
    : [];
  const observedListingRoutes = uniqueRoutes(
    observedListingUrls.flatMap((value) => {
      const url = canonicalizeRouteForReuse(value, null);
      return url &&
        shouldKeepRouteForReuse({
          url,
          kind: "listing",
          targetStartingUrl: input.target.startingUrl,
        })
        ? [
            {
              url,
              kind: "listing",
              label: "Observed listing route",
              confidence: 0.9,
            },
          ]
        : [];
    }),
  );
  const routeAnchor = apiUnavailable ? null : anchorUrl;
  const existingRouteKinds = new Map<string, ReusableRouteKind>();
  for (const route of input.currentArtifact?.intelligence.collection
    .startingRoutes ?? []) {
    const normalizedUrl = canonicalizeRouteForReuse(route.url, routeAnchor);
    if (normalizedUrl) {
      existingRouteKinds.set(normalizedUrl, route.kind);
    }
  }

  // Prefer observed attempt phase/context and detailRoutePatterns over URL-keyword heuristics.
  const observedUrlEntries: Array<{
    url: string;
    attemptPhase: SourceDebugWorkerAttempt["phase"];
    contextLine?: string;
  }> = [];
  for (const attempt of orderedAttempts) {
    for (const fact of attempt.confirmedFacts) {
      for (const url of extractSameHostUrls(input.target, [fact])) {
        observedUrlEntries.push({
          url,
          attemptPhase: attempt.phase,
          contextLine: fact,
        });
      }
    }
    for (const signal of attempt.phaseEvidence?.routeSignals ?? []) {
      for (const url of extractSameHostUrls(input.target, [signal])) {
        observedUrlEntries.push({
          url,
          attemptPhase: attempt.phase,
        });
      }
    }
  }
  const observedRouteKindByUrl = new Map<string, ReusableRouteKind>();
  for (const entry of observedUrlEntries) {
    const normalizedUrl = canonicalizeRouteForReuse(entry.url, anchorUrl);
    if (!normalizedUrl) {
      continue;
    }
    const observedKind = inferObservedRouteKindFromContext({
      url: normalizedUrl,
      targetStartingUrl: input.target.startingUrl,
      attemptPhase: entry.attemptPhase,
      ...(entry.contextLine ? { contextLine: entry.contextLine } : {}),
      existingRouteKinds,
      detailRoutePatterns,
    });
    if (observedKind) {
      observedRouteKindByUrl.set(normalizedUrl, observedKind);
    }
  }

  const normalizedStartingUrl = canonicalizeRouteForReuse(
    input.target.startingUrl,
    anchorUrl,
  );
  const startingUrlPreferredKind =
    (normalizedStartingUrl
      ? (observedRouteKindByUrl.get(normalizedStartingUrl) ??
        existingRouteKinds.get(normalizedStartingUrl) ??
        null)
      : null) ?? null;

  const missingProviderRoute = provider?.publicApiUrlTemplate
    ? canonicalizeRouteForReuse(provider.publicApiUrlTemplate, null)
    : null;
  const replayListingUrls =
    passedReplayAttempt?.phaseEvidence?.listingPageUrls ?? [];
  const replayUsedDifferentEntry =
    apiUnavailable &&
    normalizedStartingUrl !== null &&
    replayListingUrls.length > 0 &&
    !replayListingUrls.some(
      (url) => canonicalizeRouteForReuse(url, anchorUrl) === normalizedStartingUrl,
    ) &&
    observedListingRoutes.length > 0;
  const startingRoutes = uniqueRoutes([
    ...observedListingRoutes,
    {
      url: input.target.startingUrl,
      label: "Starting URL",
      kind: resolveRouteKindForReuse(
        input.target.startingUrl,
        startingUrlPreferredKind,
      ),
      confidence: 0.6,
    },
    ...(
      input.currentArtifact?.intelligence.collection.startingRoutes ?? []
    ).flatMap((route) => {
      const normalizedUrl = canonicalizeRouteForReuse(route.url, routeAnchor);
      if (!normalizedUrl) {
        return [];
      }

      const preferredKind =
        observedRouteKindByUrl.get(normalizedUrl) ?? route.kind;
      const normalizedKind = resolveRouteKindForReuse(
        normalizedUrl,
        preferredKind,
      );
      return shouldKeepRouteForReuse({
        url: normalizedUrl,
        kind: normalizedKind,
        targetStartingUrl: input.target.startingUrl,
      })
        ? [{ ...route, url: normalizedUrl, kind: normalizedKind }]
        : [];
    }),
    ...discoveredUrls.flatMap((url) => {
      const normalizedUrl = canonicalizeRouteForReuse(url, anchorUrl);
      if (!normalizedUrl) {
        return [];
      }

      const preferredKind =
        observedRouteKindByUrl.get(normalizedUrl) ??
        inferObservedRouteKindFromContext({
          url: normalizedUrl,
          targetStartingUrl: input.target.startingUrl,
          existingRouteKinds,
          detailRoutePatterns,
        });
      const kind = resolveRouteKindForReuse(normalizedUrl, preferredKind);
      return shouldKeepRouteForReuse({
        url: normalizedUrl,
        kind,
        targetStartingUrl: input.target.startingUrl,
      })
        ? [
            {
              url: normalizedUrl,
              label: "Observed route",
              kind,
              confidence: 0.84,
            },
          ]
        : [];
    }),
  ]).filter((route) => {
    if (!apiUnavailable) return true;
    const url = canonicalizeRouteForReuse(route.url, null);
    return (
      (missingProviderRoute === null || url !== missingProviderRoute) &&
      (!replayUsedDifferentEntry || url !== normalizedStartingUrl)
    );
  });
  const searchRouteTemplates = uniqueRoutes(
    startingRoutes.filter((route) => route.kind === "search"),
  );
  const preferredMethod: SourceIntelligenceArtifact["collection"]["preferredMethod"] =
    input.currentArtifact?.intelligence.overrides.forceMethod ??
    (apiUnavailable && passedReplayAttempt
      ? "browser"
      : inferPreferredCollectionMethod(
          provider,
          startingRoutes,
          input.currentArtifact,
        ));
  const stableControlNames = extractConciseControlNames(orderedAttempts);
  const selectorFingerprints = extractSelectorFingerprints({
    attempts: orderedAttempts,
    stableControlNames,
    detailRoutePatterns,
    startingRoutes,
    targetStartingUrl: input.target.startingUrl,
  });
  const listingMarkers = deduplicateTopicLines([
    ...(
      input.currentArtifact?.intelligence.collection.listingMarkers ?? []
    ).filter((line) => !isRuntimeStopNotice(line)),
    ...stableControlNames.filter((value) =>
      /job|listing|result|card/i.test(value),
    ),
    ...orderedAttempts.flatMap((attempt) =>
      attempt.confirmedFacts
        .filter(
          (fact) =>
            !/^apply note:/i.test(fact) && LISTING_MARKER_PATTERN.test(fact),
        )
        .map(stripGuidanceLabelPrefix),
    ),
  ]);
  const authMarkers = deduplicateTopicLines(
    orderedAttempts.flatMap((attempt) => {
      const markers: string[] = [];
      if (attempt.outcome === "blocked_auth" && attempt.resultSummary.trim()) {
        markers.push(attempt.resultSummary.trim());
      }
      const isApplyOrReplay =
        attempt.phase === "apply_path_validation" ||
        attempt.phase === "replay_verification";
      if (
        isApplyOrReplay &&
        lineReportsAuthRequirement(attempt.resultSummary, true)
      ) {
        markers.push(attempt.resultSummary.trim());
      }
      for (const fact of attempt.confirmedFacts) {
        const isApplyFact = /^apply note:/i.test(fact);
        if (lineReportsAuthRequirement(fact, isApplyFact || isApplyOrReplay)) {
          markers.push(stripGuidanceLabelPrefix(fact));
        }
      }
      for (const warning of [
        ...(attempt.phaseEvidence?.warnings ?? []),
        ...(attempt.blockerSummary ? [attempt.blockerSummary] : []),
      ]) {
        if (lineReportsAuthRequirement(warning, false)) {
          markers.push(stripGuidanceLabelPrefix(warning));
        }
      }
      return markers;
    }),
  );
  const consentMarkers = deduplicateTopicLines(
    orderedAttempts.flatMap((attempt) => [
      ...(attempt.phaseEvidence?.warnings ?? []).filter((warning) =>
        CONSENT_MARKER_PATTERN.test(warning),
      ),
      ...(attempt.blockerSummary &&
      CONSENT_MARKER_PATTERN.test(attempt.blockerSummary)
        ? [attempt.blockerSummary]
        : []),
      ...attempt.confirmedFacts
        .filter((fact) => CONSENT_MARKER_PATTERN.test(fact))
        .map(stripGuidanceLabelPrefix),
    ]),
  );
  const questionSurfaceHints = deduplicateTopicLines([
    ...(input.currentArtifact?.intelligence.apply.questionSurfaceHints ?? []).filter(
      (hint) => isApplicationQuestionSurfaceHint(hint),
    ),
    ...orderedAttempts.flatMap((attempt) => {
      const isApplyOrReplay =
        attempt.phase === "apply_path_validation" ||
        attempt.phase === "replay_verification";
      return [
        ...attempt.confirmedFacts
          .filter(
            (fact) =>
              (/^apply note:/iu.test(fact) || isApplyOrReplay) &&
              isApplicationQuestionSurfaceHint(fact),
          )
          .map(stripGuidanceLabelPrefix),
        ...(isApplyOrReplay &&
        isApplicationQuestionSurfaceHint(attempt.resultSummary)
          ? [attempt.resultSummary.trim()]
          : []),
      ];
    }),
  ]);
  const resumeUploadHints = deduplicateTopicLines([
    ...(input.currentArtifact?.intelligence.apply.resumeUploadHints ?? []),
    ...orderedAttempts.flatMap((attempt) => [
      ...attempt.confirmedFacts
        .filter((fact) => RESUME_UPLOAD_HINT_PATTERN.test(fact))
        .map(stripGuidanceLabelPrefix),
      ...((attempt.phase === "apply_path_validation" ||
        attempt.phase === "replay_verification") &&
      RESUME_UPLOAD_HINT_PATTERN.test(attempt.resultSummary)
        ? [attempt.resultSummary.trim()]
        : []),
    ]),
  ]);
  const failureFingerprints = uniqueStrings(
    input.attempts.flatMap((attempt) =>
      attempt.outcome === "succeeded"
        ? []
        : [
            ...(attempt.blockerSummary ? [attempt.blockerSummary] : []),
            ...(attempt.completionReason &&
            attempt.completionMode !== "structured_finish"
              ? [attempt.completionReason]
              : []),
          ],
    ),
  );
  const replayVerified =
    input.verification?.outcome === "passed" || Boolean(passedReplayAttempt);
  const verifiedAt =
    (input.verification?.outcome === "passed"
      ? input.verification.verifiedAt
      : null) ??
    (passedReplayAttempt
      ? (passedReplayAttempt.completedAt ?? passedReplayAttempt.startedAt)
      : null) ??
    input.currentArtifact?.verification?.verifiedAt ??
    null;

  return SourceIntelligenceArtifactSchema.parse({
    provider,
    collection: {
      preferredMethod,
      rankedMethods: uniqueStrings(
        [
          input.currentArtifact?.intelligence.overrides.forceMethod ?? null,
          preferredMethod,
          provider?.apiAvailability === "available" ? "api" : null,
          searchRouteTemplates.length > 0 ? "listing_route" : null,
          startingRoutes.some(
            (route) => route.kind === "listing" || route.kind === "collection",
          )
            ? "careers_page"
            : null,
          "fallback_search",
        ].filter(
          (
            value,
          ): value is SourceIntelligenceArtifact["collection"]["preferredMethod"] =>
            value !== null,
        ),
      ),
      startingRoutes,
      searchRouteTemplates,
      detailRoutePatterns,
      listingMarkers,
    },
    apply: {
      applyPath: inferApplyPath(input.attempts, input.currentArtifact),
      authMarkers,
      consentMarkers,
      questionSurfaceHints,
      resumeUploadHints,
    },
    reliability: {
      selectorFingerprints,
      stableControlNames,
      failureFingerprints,
      verifiedAt,
      freshnessNotes: uniqueStrings([
        ...(replayVerified ||
        input.currentArtifact?.verification?.outcome === "passed"
          ? ["Replay verification succeeded."]
          : []),
        ...(input.currentArtifact?.intelligence.reliability.freshnessNotes ??
          []),
      ]),
    },
    overrides: input.currentArtifact?.intelligence.overrides ?? {
      forceMethod: null,
      deniedRoutePatterns: [],
      extraStartingRoutes: [],
    },
  });
}

export function inferSourceIntelligenceFromTarget(input: {
  target: JobDiscoveryTarget;
  currentArtifact: SourceInstructionArtifact | null;
}): SourceIntelligenceArtifact {
  if (input.currentArtifact?.intelligence) {
    return SourceIntelligenceArtifactSchema.parse(
      input.currentArtifact.intelligence,
    );
  }

  const provider = detectProvider(input.target, []);
  const startingRoute = {
    url: input.target.startingUrl,
    label: "Starting URL",
    kind: inferRouteKind(input.target.startingUrl),
    confidence: 0.72,
  };

  return SourceIntelligenceArtifactSchema.parse({
    provider,
    collection: {
      preferredMethod: inferPreferredCollectionMethod(
        provider,
        [startingRoute],
        input.currentArtifact,
      ),
      rankedMethods: uniqueStrings(
        [
          provider?.apiAvailability === "available" ? "api" : null,
          startingRoute.kind === "search" ? "listing_route" : null,
          startingRoute.kind === "listing" ||
          startingRoute.kind === "collection"
            ? "careers_page"
            : null,
          "careers_page",
          "fallback_search",
        ].filter(
          (value): value is JobDiscoveryCollectionMethod => value !== null,
        ),
      ),
      startingRoutes: [startingRoute],
      searchRouteTemplates:
        startingRoute.kind === "search" ? [startingRoute] : [],
      detailRoutePatterns: [],
      listingMarkers: [],
    },
    apply: {
      applyPath: "unknown",
      authMarkers: [],
      consentMarkers: [],
      questionSurfaceHints: [],
      resumeUploadHints: [],
    },
    reliability: {
      selectorFingerprints: [],
      stableControlNames: [],
      failureFingerprints: [],
      verifiedAt: null,
      freshnessNotes: [
        "Derived from the current target URL before source-debug validation.",
      ],
    },
    overrides: {
      forceMethod: null,
      deniedRoutePatterns: [],
      extraStartingRoutes: [],
    },
  });
}

export function buildDiscoveryStartingUrls(
  target: JobDiscoveryTarget,
  artifact: SourceInstructionArtifact | null,
): string[] {
  if (!artifact) {
    return [target.startingUrl];
  }

  const anchorUrl = tryParseUrl(target.startingUrl);
  const normalizeRoute = (url: string) =>
    canonicalizeRouteForReuse(url, anchorUrl);
  const verifiedBrowserFallback =
    artifact.intelligence.collection.preferredMethod === "browser" &&
    artifact.intelligence.provider?.apiAvailability === "unavailable";
  const deniedRoutes = resolveDeniedDiscoveryRoutes(artifact, anchorUrl);
  const isDeniedRoute = (url: string | null) =>
    url != null && deniedRoutes.some((deniedRoute) => deniedRoute === url);
  const overrideRoutes = (
    artifact.intelligence.overrides.extraStartingRoutes ?? []
  ).flatMap((route) => {
    const normalized = normalizeRoute(route);
    const kind = normalized ? inferRouteKind(normalized) : null;
    return normalized &&
      kind &&
      shouldKeepRouteForReuse({
        url: normalized,
        kind,
        targetStartingUrl: target.startingUrl,
      }) &&
      !isDeniedRoute(normalized)
      ? [normalized]
      : [];
  });
  const searchRoutes =
    artifact.intelligence.collection.searchRouteTemplates.flatMap((route) => {
      const normalized = normalizeRoute(route.url);
      const kind = normalized
        ? resolveRouteKindForReuse(normalized, route.kind)
        : null;
      return normalized &&
        kind &&
        shouldKeepRouteForReuse({
          url: normalized,
          kind,
          targetStartingUrl: target.startingUrl,
        }) &&
        !isDeniedRoute(normalized)
        ? [normalized]
        : [];
    });
  const learnedStartingRoutes =
    artifact.intelligence.collection.startingRoutes.flatMap((route) => {
      const normalized = canonicalizeRouteForReuse(
        route.url,
        verifiedBrowserFallback ? null : anchorUrl,
      );
      const kind = normalized
        ? resolveRouteKindForReuse(normalized, route.kind)
        : null;
      return normalized &&
        kind &&
        shouldKeepRouteForReuse({
          url: normalized,
          kind,
          targetStartingUrl: target.startingUrl,
        }) &&
        !isDeniedRoute(normalized) &&
        normalized !== target.startingUrl
        ? [normalized]
        : [];
    });
  const preferredMethod =
    artifact.intelligence.overrides.forceMethod ??
    artifact.intelligence.collection.preferredMethod;
  const normalizedStartingUrl = normalizeRoute(target.startingUrl);
  const startingUrlRoute =
    normalizedStartingUrl && !isDeniedRoute(normalizedStartingUrl)
      ? [target.startingUrl]
      : [];

  // The search agent types the person's search into the site itself; no
  // rule picks a keyword for it (ADR 0041).
  const routes = uniqueStrings(
    (preferredMethod === "careers_page" || preferredMethod === "browser"
      ? [
          ...overrideRoutes,
          ...learnedStartingRoutes,
          ...searchRoutes,
          ...startingUrlRoute,
        ]
      : [
          ...overrideRoutes,
          ...searchRoutes,
          ...learnedStartingRoutes,
          ...startingUrlRoute,
        ]
    ).filter((value): value is string => Boolean(value)),
  );

  if (routes.length > 0) {
    return routes;
  }

  return startingUrlRoute;
}

function resolveDeniedDiscoveryRoutes(
  artifact: SourceInstructionArtifact,
  anchorUrl: URL | null,
): string[] {
  const normalizeDeniedRoute = (value: string): string | null => {
    const normalizedValue = value.trim();
    if (!normalizedValue) {
      return null;
    }

    if (normalizedValue.startsWith("/") && anchorUrl) {
      return canonicalizeRouteForReuse(
        new URL(normalizedValue, anchorUrl).toString(),
        anchorUrl,
      );
    }

    return canonicalizeRouteForReuse(normalizedValue, anchorUrl);
  };
  const deniedRouteOverrides = (
    artifact.intelligence.overrides.deniedRoutePatterns ?? []
  ).flatMap((pattern) => {
    const normalized = normalizeDeniedRoute(pattern);
    return normalized ? [normalized] : [];
  });
  const deniedRouteHints = [
    ...artifact.searchGuidance,
    ...artifact.navigationGuidance,
    ...artifact.warnings,
  ].flatMap((line) => {
    const normalizedLine = normalizeText(line);
    const lineDisprovesRoute =
      normalizedLine.includes("returns 404") ||
      normalizedLine.includes("not a working search endpoint") ||
      normalizedLine.includes("broken route");

    if (!lineDisprovesRoute) {
      return [] as string[];
    }

    const implicitDeniedRoutes = [
      normalizedLine.includes("search route") ||
      normalizedLine.includes("search endpoint")
        ? normalizeDeniedRoute("/search")
        : null,
    ].filter((value): value is string => value !== null);

    const absoluteUrlMatches = line.match(/https?:\/\/[^\s)\]>",]+/gi) ?? [];
    const relativePathMatches =
      line.match(
        /(?:^|[\s(])((?:\/[A-Za-z0-9._~!$&'()*+,;=:@%-]+)+(?:\/)?(?:\?[^\s)\]>",]+)?)/g,
      ) ?? [];

    return uniqueStrings([
      ...implicitDeniedRoutes,
      ...absoluteUrlMatches,
      ...relativePathMatches.map((match) => {
        const trimmedMatch = match.trim();
        return trimmedMatch.startsWith("/")
          ? trimmedMatch
          : trimmedMatch.slice(trimmedMatch.indexOf("/"));
      }),
    ])
      .map((value) => value.replace(/[.,;:!?]+$/g, ""))
      .flatMap((value) => {
        const normalized = normalizeDeniedRoute(value);
        return normalized ? [normalized] : [];
      });
  });

  return uniqueStrings([...deniedRouteOverrides, ...deniedRouteHints]);
}

function htmlToText(value: string | null | undefined): string {
  if (!value) {
    return "";
  }

  // Public providers can return escaped HTML. Decode it before removing
  // markup and before truncating summaries, or a summary contains only tags.
  let decoded = value;
  for (let pass = 0; pass < 2; pass += 1) {
    decoded = decoded
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&apos;|&#39;/gi, "'")
      .replace(/&#(x[0-9a-f]+|\d+);/gi, (entity, code: string) => {
        const point = code.toLowerCase().startsWith("x")
          ? Number.parseInt(code.slice(1), 16)
          : Number.parseInt(code, 10);
        return point > 0 && point <= 0x10ffff
          ? String.fromCodePoint(point)
          : entity;
      });
  }

  return decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?\s*>|<\/(?:p|div|li|ul|ol|h[1-6])\s*>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeProviderDateTime(
  value: string | number | null | undefined,
): string | null {
  if (!value) {
    return null;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return null;
    }

    const numericDate = new Date(value);
    return Number.isNaN(numericDate.getTime())
      ? null
      : numericDate.toISOString();
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^-?\d+$/.test(trimmed)) {
    const numericValue = Number(trimmed);
    if (!Number.isFinite(numericValue)) {
      return null;
    }

    const numericDate = new Date(numericValue);
    return Number.isNaN(numericDate.getTime())
      ? null
      : numericDate.toISOString();
  }

  const parsedAt = Date.parse(trimmed);
  if (Number.isNaN(parsedAt)) {
    return null;
  }

  const parsedDate = new Date(parsedAt);
  return Number.isNaN(parsedDate.getTime()) ? null : parsedDate.toISOString();
}

function inferWorkModes(
  location: string | null | undefined,
): JobPosting["workMode"] {
  const normalized = normalizeText(location ?? "");
  if (!normalized) {
    return [];
  }
  if (normalized.includes("remote")) {
    return ["remote"];
  }
  if (normalized.includes("hybrid")) {
    return ["hybrid"];
  }
  if (
    /\bon[\s-]?site\b/u.test(normalized) &&
    !/\b(?:not|no|without)\s+(?:an?\s+)?on[\s-]?site\b/u.test(normalized)
  ) {
    return ["onsite"];
  }
  return [];
}

/** Silence (no answer, no bytes) that ends a feed request. */
const PROVIDER_API_TIMEOUT_MS = 30_000;
/** Feed jobs converted between turns of the event loop. */
const PROVIDER_API_JOBS_PER_TURN = 25;
const SUMMARY_MAX_LENGTH = 280;

class ProviderApiStatusError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null,
  ) {
    super(`Public provider API returned ${status}.`);
    this.name = "ProviderApiStatusError";
  }
}

function readRetryAfterMs(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

/**
 * What the person reads when a board's feed could not be collected. A
 * failure that passes (the network, a slow or busy board) says it is tried
 * again; `source-health` keeps those out of a source's health. A missing
 * list points at the address, which only the person can fix.
 */
function describeProviderFailure(error: unknown): string {
  if (error instanceof ProviderApiStatusError) {
    if (error.status === 404 || error.status === 410) {
      return `No job list was found at this board's address (HTTP ${error.status}). Check the address with Edit.`;
    }
    if (error.status === 429 || error.status >= 500) {
      return `The job board answered with an error (HTTP ${error.status}); it is tried again on the next search.`;
    }
    return `The job board refused to share its job list (HTTP ${error.status}).`;
  }
  if (isAbortError(error)) {
    return "The job board did not answer in time; it is tried again on the next search.";
  }
  if (error instanceof TypeError) {
    return "The job board could not be reached; it is tried again on the next search.";
  }
  return "The job board's job list could not be read.";
}

function waitBeforeRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function resolveProviderCompanyLabel(input: {
  targetLabel: string;
  targetStartingUrl: string;
  providerLabel: string;
  providerIdentifier: string | null;
}): string {
  // A source's URL or hostname identifies its host, not the employer. Check
  // before stripping provider/jobs words, which can leave a plausible-looking
  // fragment of an ATS domain in the company field.
  const targetUrl = tryParseUrl(input.targetStartingUrl);
  const normalizeAddress = (value: string) =>
    value.trim().replace(/\/+$/u, "").toLocaleLowerCase();
  const isSourceAddressLabel =
    targetUrl !== null &&
    [
      targetUrl.hostname,
      targetUrl.host,
      `${targetUrl.host}${targetUrl.pathname}`,
      input.targetStartingUrl,
    ].some(
      (address) =>
        normalizeAddress(address) === normalizeAddress(input.targetLabel),
    );
  const providerPattern = new RegExp(
    `\\b${escapeRegularExpression(input.providerLabel)}\\b`,
    "giu",
  );
  const cleanedTargetLabel = input.targetLabel
    .replace(providerPattern, " ")
    .replace(/\b(?:job board|jobs|careers)\b/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();

  const normalizedTargetLabel = normalizeText(cleanedTargetLabel);
  const isGenericTargetLabel = [
    "primary target",
    "target site",
    "job source",
    "careers source",
  ].includes(normalizedTargetLabel);
  if (cleanedTargetLabel && !isGenericTargetLabel && !isSourceAddressLabel) {
    return cleanedTargetLabel;
  }

  const providerCompany = (input.providerIdentifier ?? input.targetLabel)
    .replace(/[._-]+/gu, " ")
    .replace(/\bjobs?\b/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return providerCompany.replace(/\b\p{L}/gu, (character) =>
    character.toLocaleUpperCase(),
  );
}

/**
 * Ends a feed request that went quiet: no answer and no body bytes for
 * `quietMs`. Time the main process
 * spent on other work does not count as quiet: when the timer comes due it
 * first lets the network events waiting behind that work run (one turn of
 * the event loop) and ends the request only if none of them moved it. A busy
 * search used to time out feeds whose bytes had already arrived.
 */
/** The feed's JSON, read chunk by chunk so each chunk counts as progress. */
async function readFeedBytes(
  response: Response,
  onProgress: () => void,
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader)
    return typeof response.arrayBuffer === "function"
      ? new Uint8Array(await response.arrayBuffer())
      : new TextEncoder().encode(JSON.stringify(await response.json()));
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onProgress();
    chunks.push(value);
    length += value.byteLength;
  }
  const payload = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    payload.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return payload;
}

function composeAbortSignals(
  timeoutSignal: AbortSignal,
  signal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  if (!signal) {
    return {
      signal: timeoutSignal,
      cleanup: () => undefined,
    };
  }

  if (signal.aborted || timeoutSignal.aborted) {
    const controller = new AbortController();
    controller.abort();
    return {
      signal: controller.signal,
      cleanup: () => undefined,
    };
  }

  const controller = new AbortController();
  const cleanup = () => {
    signal.removeEventListener("abort", abort);
    timeoutSignal.removeEventListener("abort", abort);
  };
  const abort = () => {
    cleanup();
    controller.abort();
  };
  signal.addEventListener("abort", abort, { once: true });
  timeoutSignal.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    cleanup,
  };
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";
}

function normalizeProviderJobUrl(
  value: string | null | undefined,
): string | null {
  const parsed = tryParseUrl(value ?? "");
  if (!parsed) {
    return null;
  }

  parsed.hash = "";
  parsed.search = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
  return parsed.toString();
}

function isExactProviderJobTarget(
  job: {
    sourceJobId: string | null;
    canonicalUrl: string | null;
    applicationUrl: string | null;
  },
  targetUrl: string,
): boolean {
  const normalizedTarget = normalizeProviderJobUrl(targetUrl);
  if (!normalizedTarget) {
    return false;
  }

  if (
    [job.canonicalUrl, job.applicationUrl]
      .map(normalizeProviderJobUrl)
      .some((url) => url === normalizedTarget)
  ) {
    return true;
  }

  const sourceJobId = job.sourceJobId?.trim().toLowerCase();
  if (!sourceJobId) {
    return false;
  }

  const target = tryParseUrl(normalizedTarget);
  return Boolean(
    target?.pathname
      .split("/")
      .filter(Boolean)
      .some((segment) => {
        const normalizedSegment = segment.toLowerCase();
        return (
          normalizedSegment === sourceJobId ||
          normalizedSegment.endsWith(`_${sourceJobId}`) ||
          normalizedSegment.endsWith(`-${sourceJobId}`)
        );
      }),
  );
}

function toProviderJobPosting(
  job: NormalizedPublicApiJobRecord,
  input: {
    target: JobDiscoveryTarget;
    artifact: Pick<SourceInstructionArtifact, "intelligence">;
    source: JobSource;
    provider: NonNullable<SourceIntelligenceArtifact["provider"]>;
  },
): JobPosting | null {
  const { provider } = input;
  if (!job.sourceJobId || !job.title || !job.canonicalUrl) {
    return null;
  }

  const description = htmlToText(job.description);
  const summaryText = description.replace(/\s+/g, " ").trim();
  const summary =
    summaryText.length > SUMMARY_MAX_LENGTH
      ? `${summaryText.slice(0, SUMMARY_MAX_LENGTH).replace(/\s+\S*$/, "")}…`
      : summaryText;
  const applicationUrl = job.applicationUrl ?? job.canonicalUrl;
  const canonicalUrl = isExactProviderJobTarget(job, input.target.startingUrl)
    ? input.target.startingUrl
    : job.canonicalUrl;
  const location = job.location?.trim() || "Unknown";
  const explicitCompany = job.company?.trim();
  const normalizedExplicitCompany = explicitCompany?.toLocaleLowerCase();
  const normalizedProviderLabel = provider.label.trim().toLocaleLowerCase();
  const company =
    explicitCompany &&
    normalizedExplicitCompany !== normalizedProviderLabel &&
    normalizedExplicitCompany !== provider.key.toLocaleLowerCase()
      ? explicitCompany
      : resolveProviderCompanyLabel({
          targetLabel: input.target.label,
          targetStartingUrl: input.target.startingUrl,
          providerLabel: provider.label,
          providerIdentifier: provider.providerIdentifier,
        });
  return JobPostingSchema.parse({
    source: input.source,
    sourceJobId: job.sourceJobId,
    discoveryMethod: "public_api",
    collectionMethod: "api",
    canonicalUrl,
    applicationUrl,
    title: job.title,
    company,
    location,
    workMode: inferWorkModes(`${location} ${job.workplaceType ?? ""}`),
    applyPath: "external_redirect",
    easyApplyEligible: false,
    postedAt: normalizeProviderDateTime(job.postedAtValue),
    postedAtText: null,
    providerUpdatedAt: normalizeProviderDateTime(job.providerUpdatedAtValue),
    discoveredAt: new Date().toISOString(),
    salaryText: null,
    summary: summary || null,
    description: description || job.title,
    keySkills: [],
    responsibilities: [],
    minimumQualifications: [],
    preferredQualifications: [],
    seniority: null,
    employmentType: job.employmentType,
    department: job.department,
    team: job.team,
    employerWebsiteUrl: null,
    // Provider listing URLs identify the source/ATS, not the employer.
    // This adapter has no independently employer-owned domain field.
    employerDomain: null,
    atsProvider: provider.label,
    providerKey: provider.key,
    providerBoardToken: provider.boardToken,
    providerIdentifier: provider.providerIdentifier,
    titleTriageOutcome: "pass",
    sourceIntelligence: input.artifact.intelligence,
    screeningHints: {},
    keywordSignals: [],
    benefits: [],
  });
}

/** The exact same reader runs in a worker in Electron and locally in other hosts. */
export async function preparePublicProviderFeed(
  task: DiscoveryFeedTask,
): Promise<DiscoveryFeedResult> {
  const provider = task.intelligence.provider;
  const adapter =
    provider &&
    PUBLIC_API_RESPONSE_ADAPTERS[
      provider.key as keyof typeof PUBLIC_API_RESPONSE_ADAPTERS
    ];
  if (!provider || !adapter)
    throw new Error("No public provider reader is configured.");
  const parsed = parsePublicApiJobRecords(
    JSON.parse(
      typeof task.payload === "string"
        ? task.payload
        : new TextDecoder().decode(task.payload),
    ) as unknown,
    adapter,
  );
  const records = parsed.records.sort(
    (left, right) =>
      Number(isExactProviderJobTarget(right, task.target.startingUrl)) -
      Number(isExactProviderJobTarget(left, task.target.startingUrl)),
  );
  const jobs: JobPosting[] = [];
  const preparations: DiscoveryFeedResult["preparations"] = [];
  for (const [position, record] of records.entries()) {
    if (position % PROVIDER_API_JOBS_PER_TURN === 0) await yieldToEventLoop();
    const raw = toProviderJobPosting(record, {
      target: task.target,
      source: task.source,
      provider,
      artifact: { intelligence: task.intelligence },
    });
    if (!raw) continue;
    if (task.prepareForDiscovery) prepareDiscoveryPosting(raw);
    const posting = task.prepareForDiscovery
      ? toProviderAwarePosting({
          posting: raw,
          target: task.target,
          collectionMethod: "api",
          discoveryMethod: "public_api",
          intelligence: task.intelligence,
          adapterKind: task.source,
        })
      : raw;
    jobs.push(raw);
    if (task.prepareForDiscovery) {
      const preparedContent = readDiscoveryPreparation(posting)!.content!.value;
      const content = preparedContent
        ? { digest: preparedContent.digest, packed: preparedContent.packed! }
        : null;
      const keys = prepareJobIdentity(posting);
      const fingerprints = createDiscoveryListingFingerprints(posting);
      const rawContent = readDiscoveryPreparation(raw)!.content!.value;
      const screeningContent = rawContent
        ? { digest: rawContent.digest, packed: rawContent.packed! }
        : null;
      const normalized: Partial<JobPosting> = {};
      for (const field of Object.keys(posting) as Array<keyof JobPosting>) {
        if (!isDeepStrictEqual(raw[field], posting[field]))
          Object.assign(normalized, { [field]: posting[field] });
      }
      preparations.push({
        normalized,
        fingerprints,
        keys,
        screeningKeys: prepareJobIdentity(raw),
        screeningFingerprints: createDiscoveryListingFingerprints(raw),
        content,
        screeningContent,
        bodySalaryRange: prepareBodySalaryRange(posting),
        screeningBodySalaryRange: prepareBodySalaryRange(raw),
        matchAssessmentPostingFingerprint:
          readPreparedMatchAssessmentPostingFingerprint(posting) ??
          computeMatchAssessmentPostingFingerprint(posting),
        screeningMatchAssessmentPostingFingerprint:
          readPreparedMatchAssessmentPostingFingerprint(raw) ??
          computeMatchAssessmentPostingFingerprint(raw),
      });
    }
  }
  return {
    jobs,
    skippedMalformedCount:
      parsed.skippedMalformedCount + records.length - jobs.length,
    preparations,
  };
}

export async function collectPublicProviderJobs(input: {
  target: JobDiscoveryTarget;
  artifact: Pick<SourceInstructionArtifact, "intelligence">;
  source: JobSource;
  signal?: AbortSignal;
  /** Silence that ends a request; the default suits real networks. */
  timeoutMs?: number;
  /** Discovery can consume the worker's normalized postings without a second pass. */
  prepareForDiscovery?: boolean;
}): Promise<{
  jobs: JobPosting[];
  warning: string | null;
  pagesCovered?: number;
  httpStatus?: number;
}> {
  const provider = input.artifact.intelligence.provider;
  if (!provider || provider.apiAvailability !== "available") {
    return {
      jobs: [],
      warning: "No public provider API is configured for this source.",
      pagesCovered: 0,
    };
  }

  let pagesCovered = 0;
  let httpStatus: number | undefined;
  try {
    const responseAdapter =
      PUBLIC_API_RESPONSE_ADAPTERS[
        provider.key as keyof typeof PUBLIC_API_RESPONSE_ADAPTERS
      ];
    if (responseAdapter && provider.publicApiUrlTemplate) {
      const publicApiUrl = provider.publicApiUrlTemplate;
      // One request with its own time limit; the body is read inside it.
      const requestFeed = async (): Promise<Uint8Array> => {
        const timeout = createConnectionIdleTimeout(
          input.timeoutMs ?? PROVIDER_API_TIMEOUT_MS,
        );
        const composedSignal = composeAbortSignals(
          timeout.signal,
          input.signal,
        );
        try {
          httpStatus = undefined;
          const response = await fetch(publicApiUrl, {
            signal: composedSignal.signal,
          });
          httpStatus = response.status;
          timeout.progress();
          if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            throw new ProviderApiStatusError(
              response.status,
              readRetryAfterMs(response.headers.get("retry-after")),
            );
          }
          return await readFeedBytes(response, timeout.progress);
        } finally {
          composedSignal.cleanup();
          timeout.cleanup();
        }
      };

      pagesCovered += 1;
      let payload: Uint8Array;
      for (;;) {
        try {
          payload = await requestFeed();
          break;
        } catch (error) {
          input.signal?.throwIfAborted();
          if (
            !(error instanceof ProviderApiStatusError) ||
            !(
              error.status === 408 ||
              error.status === 429 ||
              error.status >= 500
            ) ||
            error.retryAfterMs === null ||
            error.retryAfterMs <= 0
          )
            throw error;
          await waitBeforeRetry(error.retryAfterMs, input.signal);
        }
      }

      const execute = getDiscoveryFeedExecutor() ?? preparePublicProviderFeed;
      const feed = {
        target: input.target,
        intelligence: input.artifact.intelligence,
        source: input.source,
        prepareForDiscovery: input.prepareForDiscovery ?? false,
      };
      const parsing = execute({ ...feed, payload }, input.signal);
      payload = new Uint8Array(0);
      let parsedPublicApiRecords: DiscoveryFeedResult;
      try {
        parsedPublicApiRecords = await parsing;
      } catch (error) {
        if (
          input.signal?.aborted ||
          !(error instanceof Error) ||
          error.name !== DISCOVERY_READER_LOST_ERROR
        )
          throw error;
        // The lost reader took the transferred bytes; read this feed here.
        parsedPublicApiRecords = await preparePublicProviderFeed({
          ...feed,
          payload: await requestFeed(),
        });
      }
      input.signal?.throwIfAborted();
      const { jobs, preparations } = parsedPublicApiRecords;
      for (const [position, preparation] of preparations.entries()) {
        const raw = jobs[position]!;
        const job = { ...raw, ...preparation.normalized };
        rememberPreparedDiscoveryPosting(raw, job);
        rememberPreparedListingContent(job, preparation.content);
        rememberPreparedListingContent(raw, preparation.screeningContent);
        rememberPreparedJobIdentity(job, preparation.keys);
        rememberPreparedJobIdentity(raw, preparation.screeningKeys);
        rememberPreparedBodySalaryRange(job, preparation.bodySalaryRange);
        rememberPreparedBodySalaryRange(
          raw,
          preparation.screeningBodySalaryRange,
        );
        rememberDiscoveryListingFingerprints(
          job,
          preparation.fingerprints,
          preparation.matchAssessmentPostingFingerprint,
        );
        rememberDiscoveryListingFingerprints(
          raw,
          preparation.screeningFingerprints,
          preparation.screeningMatchAssessmentPostingFingerprint,
        );
      }

      return {
        pagesCovered,
        ...(httpStatus !== undefined ? { httpStatus } : {}),
        jobs,
        warning:
          parsedPublicApiRecords.skippedMalformedCount > 0
            ? `${parsedPublicApiRecords.skippedMalformedCount} ${parsedPublicApiRecords.skippedMalformedCount === 1 ? "job" : "jobs"} in this board's list could not be read and ${parsedPublicApiRecords.skippedMalformedCount === 1 ? "was" : "were"} skipped.`
            : null,
      };
    }

    return {
      jobs: [],
      warning: `${provider.label} API collection is not implemented yet for this provider.`,
      pagesCovered,
    };
  } catch (error) {
    if (input.signal?.aborted) {
      throw error;
    }

    return {
      jobs: [],
      pagesCovered,
      warning: describeProviderFailure(error),
      ...(httpStatus !== undefined ? { httpStatus } : {}),
    };
  }
}
