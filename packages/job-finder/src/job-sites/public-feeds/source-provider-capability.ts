import type { JobDiscoveryTarget } from "@nestor/contracts";
import { tryParseUrl } from "../route-evidence/source-observed-urls";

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

export function detectProvider(
  target: JobDiscoveryTarget,
  urls: readonly string[],
) {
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
