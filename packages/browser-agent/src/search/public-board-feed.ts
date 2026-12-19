import {
  DiscoveryPageReadError,
  type IndexPageLog,
  type ListingCard,
  type ListingSearchReader,
  type SourceInventory,
  type WorkMode,
} from "@nestor/contracts";
import { publicationDate } from "./posting-date";
import { htmlToPlainText } from "./listing-detail-extraction";
import {
  EMPLOYER_DESTINATION_HTML_TIMEOUT_MS,
  readEmployerDestinationHtml,
  type EmployerDestinationHtmlHints,
  type EmployerDestinationHtmlPosting,
  type EmployerDestinationHtmlProbeResult,
} from "./employer-destination-html";
export {
  EMPLOYER_DESTINATION_HTML_TIMEOUT_MS,
  type EmployerDestinationHtmlHints,
  type EmployerDestinationHtmlPosting,
  type EmployerDestinationHtmlProbeResult,
};
import {
  atsFeedEndpoint,
  atsProviderForAtsFeedUrl,
  collectAtsFeed,
  catalogMetadataIssue,
  hasAtsPostingDetailAdapter,
  isActiveOpeningsAtsFeedUrl,
  isActiveOpeningsAtsPostingUrl,
  probeAtsPostingDetail,
  parseFeedXml,
  type FeedElement,
  PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
  readFailure,
  type StructuredAtsPosting,
  type StructuredAtsPostingProbeResult,
  type StructuredAtsPostingUnavailableEvidence,
} from "./ats-public-feed";

export type {
  StructuredAtsPostingProbeResult,
  StructuredAtsPostingUnavailableEvidence,
};
import { postingUrlKey } from "./known-listings";
import { fingerprint } from "./fingerprint";
import {
  createPaginationWindowTracker,
  type PaginationProgressFact,
} from "./pagination-exhaustion";
import {
  invokeUndatedPaginationCheck,
  UNDATED_PAGINATION_CHECK_CADENCE,
  UndatedPaginationCheckpointError,
  type UndatedPaginationDecision,
  type UndatedPaginationPageSample,
} from "./undated-pagination-decision";

const FEED_CARDS_YIELD_BUDGET_MS = 8;

function feedHtmlToPlainText(value: string): string {
  return value ? htmlToPlainText(value) : "";
}

function yieldFeedParsingTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

interface XmlBoardJob {
  id: string;
  title: string;
  company_name: string;
  jobUrl: string;
  applyUrl: string;
  lists: Array<{ text: string; content: string }>;
  categories: { allLocations: string[] };
  department: string;
  metadata: Array<{ name: string; value: string }>;
  publishedAt: string | null;
  employmentType?: string;
  workplaceType?: string;
}

interface XmlBoard {
  provider: string;
  hosts: string[];
  path: string;
  boardPath: RegExp;
  postingPath: RegExp;
  rows(root: FeedElement, url: URL): XmlBoardJob[];
  alternateDescriptions?: string;
}

interface PublicBoardRule {
  provider: string;
  hosts: readonly string[];
  endpoint: string;
  xml?: XmlBoard;
  metadata: string | null;
  items: string | null;
  pageSize: number;
  /** True when the feed lists only currently open active requisitions. */
  listsOnlyActiveOpenings: boolean;
  /** For boards where the tenant is part of the catalog origin. */
  tenantOrigin?: boolean;
  /** The public route can identify a posting by a slug distinct from its internal ID. */
  postingSlugs?(row: Record<string, unknown>, board: string): string[];
  matchBoard?(url: URL): string | null;
  matchPosting(url: URL): {
    board: string;
    postingId: string;
    apiUrl: string;
    boardMode: "single" | "board_list";
  } | null;
  /**
   * The provider's embed mode: the posting page and form an employer places
   * on its own site, served even when the hosted board is turned off.
   */
  embedded?: {
    url(hostedUrl: string): string;
    /** The employer facts the embedded page carries for this posting. */
    read(
      html: string,
      postingId: string,
    ): { company: string; careersPage: string | null } | null;
  };
}

function xmlBoard(xml: XmlBoard): PublicBoardRule {
  const endpoint = `https://{board}${xml.path}`;
  const tenant = (url: URL) => {
    const [label, ...domain] = url.hostname.split(".");
    return label &&
      label !== "www" &&
      label !== "app" &&
      xml.hosts.includes(`*.${domain.join(".")}`)
      ? url.hostname
      : null;
  };
  return {
    provider: xml.provider,
    hosts: xml.hosts,
    endpoint,
    xml,
    metadata: null,
    items: null,
    pageSize: 0,
    listsOnlyActiveOpenings: true,
    matchBoard(url) {
      return xml.boardPath.test(url.pathname) ? tenant(url) : null;
    },
    matchPosting(url) {
      const board = tenant(url);
      const postingId = xml.postingPath.exec(url.pathname)?.[1];
      if (!board || !postingId) return null;
      return {
        board,
        postingId,
        apiUrl: endpoint.replace("{board}", board),
        boardMode: "board_list",
      };
    },
  };
}

/** Provider protocols live here; orchestration never contains individual board rules. */
const SOURCE_CAPABILITY_RULES: readonly PublicBoardRule[] = [
  xmlBoard({
    provider: "personio",
    hosts: ["*.jobs.personio.de", "*.jobs.personio.com"],
    path: "/xml",
    boardPath: /^\/(?:xml\/?)?$/u,
    postingPath: /^\/job\/(\d+)\/?$/u,
    // Some boards return every position but no descriptions in the default locale.
    alternateDescriptions: "?language=en",
    rows(root, url) {
      if (
        root.name !== "workzag-jobs" ||
        root.text.trim() ||
        root.children.some((child) => child.name !== "position")
      )
        throw new Error("Expected a positions feed.");
      const positions = root.all("position");
      // A position can omit its legal entity. Use the tenant name only
      // when the feed itself publishes it as an employer name.
      const tenant = url.hostname.split(".")[0];
      const brand = positions
        .map((job) => job.value("subcompany").split(" ")[0])
        .find((name) => name?.toLowerCase() === tenant);
      return positions.map((job) => {
        const id = job.value("id");
        if (!/^\d+$/u.test(id)) throw new Error("Missing position ID.");
        const jobUrl = new URL(`/job/${id}`, url).href;
        const offices = job.child("additionalOffices")?.all("office") ?? [];
        const sections =
          job.child("jobDescriptions")?.all("jobDescription") ?? [];
        return {
          id,
          jobUrl,
          applyUrl: jobUrl,
          title: job.value("name"),
          company_name: job.value("subcompany") || brand || "",
          categories: {
            allLocations: [
              job.value("office"),
              ...offices.map((office) => office.text.trim()),
            ],
          },
          department: job.value("department"),
          employmentType: job.value("employmentType"),
          publishedAt: job.value("createdAt"),
          metadata: job.metadata(
            "department",
            "recruitingCategory",
            "seniority",
            "schedule",
            "occupation",
            "occupationCategory",
            "yearsOfExperience",
            "keywords",
          ),
          lists: sections
            .map((section) => ({
              text: section.value("name"),
              content: section.child("value")?.text.trim() ?? "",
            }))
            .filter((section) => section.content),
        };
      });
    },
  }),
  xmlBoard({
    provider: "teamtailor",
    hosts: ["*.teamtailor.com"],
    path: "/jobs.rss",
    boardPath: /^\/(?:jobs(?:\.rss)?\/?)?$/u,
    postingPath: /^\/jobs\/(\d+)(?:-[^/]+)?(?:\/applications\/new)?\/?$/u,
    rows(root, url) {
      const channel = root.child("channel");
      if (
        root.name !== "rss" ||
        root.text.trim() ||
        root.children.length !== 1 ||
        !channel ||
        channel.text.trim() ||
        !channel.value("title") ||
        channel.children.some(
          (child) =>
            child.name.toLowerCase() === "item" && child.name !== "item",
        )
      )
        throw new Error("Expected an RSS channel.");
      const company = channel.value("title");
      const workModes = new Map([
        ["none", "onsite"],
        ["true", "remote"],
        ["fully", "remote"],
        ["fully_remote", "remote"],
        ["false", ""],
      ]);
      return channel.all("item").map((job) => {
        const link = new URL(job.value("link"), url);
        const id = this.postingPath.exec(link.pathname)?.[1];
        if (!id || !/^https?:$/u.test(link.protocol))
          throw new Error("Invalid RSS posting link.");
        const locations = (job.child("tt:locations") ?? job).all("tt:location");
        const remote = (
          job.value("remoteStatus") || job.value("tt:remote")
        ).toLowerCase();
        const published = Date.parse(job.value("pubDate"));
        return {
          id,
          jobUrl: link.href,
          applyUrl: link.href,
          title: job.value("title"),
          company_name: company,
          categories: {
            allLocations: locations.map((place) => {
              const parts = [
                place.value("tt:name"),
                place.value("tt:city"),
                place.value("tt:country"),
              ];
              return (
                [...new Set(parts.filter(Boolean))].join(", ") ||
                place.text.trim()
              );
            }),
          },
          department: job.value("tt:department"),
          workplaceType: workModes.get(remote) ?? remote,
          metadata: job.metadata(
            "tt:department",
            "tt:role",
            "tt:division",
            "tt:remote",
            "remoteStatus",
          ),
          publishedAt: Number.isFinite(published)
            ? new Date(published).toISOString()
            : null,
          lists: [
            { text: "", content: job.child("description")?.text.trim() ?? "" },
          ],
        };
      });
    },
  }),
  {
    provider: "greenhouse",
    hosts: [
      "boards.greenhouse.io",
      "job-boards.greenhouse.io",
      "boards.eu.greenhouse.io",
      "job-boards.eu.greenhouse.io",
    ],
    endpoint:
      "https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true",
    metadata: "https://boards-api.greenhouse.io/v1/boards/{board}",
    items: "jobs",
    pageSize: 0,
    listsOnlyActiveOpenings: true,
    matchBoard(url) {
      if (url.searchParams.has("gh_jid")) return null;
      const parts = url.pathname.split("/").filter(Boolean);
      if (
        parts.length === 2 &&
        parts[0]?.toLowerCase() === "embed" &&
        parts[1]?.toLowerCase() === "job_board"
      ) {
        return url.searchParams.get("for")?.trim() || null;
      }
      const board = parts[0] ? decodePathSegment(parts[0]) : null;
      if (!board || board === "embed" || board === "v1") return null;
      if (
        parts.length === 1 ||
        (parts.length === 2 && parts[1]?.toLowerCase() === "jobs")
      ) {
        return board;
      }
      return null;
    },
    matchPosting(url) {
      const parts = url.pathname.split("/").filter(Boolean);
      const ghJid = url.searchParams.get("gh_jid")?.trim() ?? "";
      if (
        parts.length === 2 &&
        parts[0]?.toLowerCase() === "embed" &&
        parts[1]?.toLowerCase() === "job_app"
      ) {
        const board = url.searchParams.get("for")?.trim() ?? "";
        const token = url.searchParams.get("token")?.trim() ?? "";
        if (board && /^\d+$/u.test(token)) {
          return {
            board,
            postingId: token,
            apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(token)}`,
            boardMode: "single",
          };
        }
        return null;
      }
      const board = parts[0] ?? "";
      if (!board || board === "embed" || board === "v1") return null;
      if (
        parts.length === 3 &&
        parts[1]?.toLowerCase() === "jobs" &&
        /^\d+$/u.test(parts[2] ?? "")
      ) {
        const jobId = parts[2] ?? "";
        return {
          board,
          postingId: jobId,
          apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(jobId)}`,
          boardMode: "single",
        };
      }
      if (
        (parts.length === 1 ||
          (parts.length === 2 && parts[1]?.toLowerCase() === "jobs")) &&
        /^\d+$/u.test(ghJid)
      ) {
        return {
          board,
          postingId: ghJid,
          apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(ghJid)}`,
          boardMode: "single",
        };
      }
      return null;
    },
  },
  {
    provider: "lever",
    hosts: ["jobs.lever.co"],
    endpoint:
      "https://api.lever.co/v0/postings/{board}?mode=json&limit=250&skip=0",
    metadata: null,
    items: null,
    pageSize: 250,
    listsOnlyActiveOpenings: true,
    matchPosting(url) {
      const parts = url.pathname.split("/").filter(Boolean);
      const isDetail =
        parts.length === 2 ||
        (parts.length === 3 && parts[2]?.toLowerCase() === "apply");
      if (!isDetail || !parts[0] || !parts[1]) return null;
      if (parts[0] === "v0" || parts[1] === "embed") return null;
      return {
        board: parts[0],
        postingId: parts[1],
        apiUrl: `https://api.lever.co/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`,
        boardMode: "single",
      };
    },
  },
  {
    provider: "lever",
    hosts: ["jobs.eu.lever.co"],
    endpoint:
      "https://api.eu.lever.co/v0/postings/{board}?mode=json&limit=250&skip=0",
    metadata: null,
    items: null,
    pageSize: 250,
    listsOnlyActiveOpenings: true,
    matchPosting(url) {
      const parts = url.pathname.split("/").filter(Boolean);
      const isDetail =
        parts.length === 2 ||
        (parts.length === 3 && parts[2]?.toLowerCase() === "apply");
      if (!isDetail || !parts[0] || !parts[1]) return null;
      if (parts[0] === "v0" || parts[1] === "embed") return null;
      return {
        board: parts[0],
        postingId: parts[1],
        apiUrl: `https://api.eu.lever.co/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`,
        boardMode: "single",
      };
    },
  },
  {
    provider: "ashby",
    hosts: ["jobs.ashbyhq.com"],
    endpoint:
      "https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true",
    metadata: null,
    items: "jobs",
    pageSize: 0,
    listsOnlyActiveOpenings: true,
    matchPosting(url) {
      const parts = url.pathname.split("/").filter(Boolean);
      const isDetail =
        parts.length === 2 ||
        (parts.length === 3 && parts[2]?.toLowerCase() === "application");
      if (!isDetail || !parts[0] || !parts[1]) return null;
      if (parts[1] === "embed") return null;
      return {
        board: parts[0],
        postingId: parts[1],
        apiUrl: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(parts[0])}?includeCompensation=true`,
        boardMode: "board_list",
      };
    },
    embedded: {
      // Ashby's embed script loads `<posting>?embed=js` into the employer's page.
      url(hostedUrl) {
        const url = new URL(hostedUrl);
        url.searchParams.set("embed", "js");
        return url.href;
      },
      read(html, postingId) {
        const data = object(scriptJson(html, "window.__appData"));
        const posting = object(data.posting);
        const organization = object(data.organization);
        const company = string(organization.name).trim();
        if (string(posting.id) !== postingId || !company) return null;
        const careersPage = URL.parse(string(organization.customJobsPageUrl));
        return {
          company,
          careersPage:
            careersPage &&
            (careersPage.protocol === "https:" ||
              careersPage.protocol === "http:")
              ? careersPage.href
              : null,
        };
      },
    },
  },
  {
    provider: "pinpoint",
    tenantOrigin: true,
    hosts: ["*.pinpointhq.com"],
    endpoint: "https://{board}.pinpointhq.com/postings.json",
    metadata: null,
    items: "data",
    pageSize: 0,
    listsOnlyActiveOpenings: true,
    matchBoard(url) {
      const host = url.hostname.toLowerCase();
      if (!host.endsWith(".pinpointhq.com")) return null;
      const board = host.slice(0, -".pinpointhq.com".length);
      if (!board || board === "www" || board.includes(".")) return null;
      const parts = url.pathname.split("/").filter(Boolean);
      const first = parts[0] ?? "";
      const second = parts[1] ?? "";
      const isBoardPath =
        parts.length === 0 ||
        (parts.length === 1 &&
          (/^[a-z]{2}(?:-[a-z]{2})?$/iu.test(first) ||
            first.toLowerCase() === "postings")) ||
        (parts.length === 2 &&
          /^[a-z]{2}(?:-[a-z]{2})?$/iu.test(first) &&
          second.toLowerCase() === "postings");
      return isBoardPath ? board : null;
    },
    matchPosting(url) {
      const host = url.hostname.toLowerCase();
      if (!host.endsWith(".pinpointhq.com")) return null;
      const board = host.slice(0, -".pinpointhq.com".length);
      if (!board || board === "www" || board.includes(".")) return null;
      const parts = url.pathname.split("/").filter(Boolean);
      const idx = parts.findIndex((part) => part.toLowerCase() === "postings");
      const postingId = idx >= 0 ? (parts[idx + 1] ?? "") : "";
      if (!postingId) return null;
      return {
        board,
        postingId,
        apiUrl: `https://${encodeURIComponent(board)}.pinpointhq.com/postings.json`,
        boardMode: "board_list",
      };
    },
  },
  {
    provider: "recruitee",
    tenantOrigin: true,
    postingSlugs(row, board) {
      const slugs = [string(row.slug).trim()].filter(Boolean);
      for (const value of [
        feedRowUrl(row),
        row.careers_apply_url,
        row.applyUrl,
      ]) {
        const url = URL.parse(string(value));
        if (!url || !["http:", "https:"].includes(url.protocol)) continue;
        const match = this.matchPosting(url);
        if (match?.board === board) slugs.push(match.postingId);
      }
      return slugs;
    },
    hosts: ["*.recruitee.com"],
    endpoint: "https://{board}.recruitee.com/api/offers/",
    metadata: null,
    items: "offers",
    pageSize: 0,
    listsOnlyActiveOpenings: true,
    matchBoard(url) {
      const host = url.hostname.toLowerCase();
      if (!host.endsWith(".recruitee.com")) return null;
      const board = host.slice(0, -".recruitee.com".length);
      if (!board || board === "www" || board === "app" || board.includes("."))
        return null;
      const parts = url.pathname.split("/").filter(Boolean);
      const first = (parts[0] ?? "").toLowerCase();
      const isBoardPath =
        parts.length === 0 ||
        (parts.length === 1 &&
          (first === "jobs" ||
            first === "o" ||
            /^[a-z]{2}(?:-[a-z]{2})?$/iu.test(first)));
      return isBoardPath ? board : null;
    },
    matchPosting(url) {
      const host = url.hostname.toLowerCase();
      if (!host.endsWith(".recruitee.com")) return null;
      const board = host.slice(0, -".recruitee.com".length);
      if (!board || board === "www" || board === "app" || board.includes("."))
        return null;
      const parts = url.pathname.split("/").filter(Boolean);
      const idx = parts.findIndex((part) => part.toLowerCase() === "o");
      const postingId = idx >= 0 ? (parts[idx + 1] ?? "") : "";
      if (!postingId) return null;
      return {
        board,
        postingId,
        apiUrl: `https://${encodeURIComponent(board)}.recruitee.com/api/offers/`,
        boardMode: "board_list",
      };
    },
  },
  {
    provider: "breezy",
    hosts: ["*.breezy.hr"],
    endpoint: "https://{board}.breezy.hr/json",
    metadata: null,
    items: null,
    pageSize: 0,
    listsOnlyActiveOpenings: true,
    matchBoard(url) {
      const host = url.hostname.toLowerCase();
      if (!host.endsWith(".breezy.hr")) return null;
      const board = host.slice(0, -".breezy.hr".length);
      if (!board || board === "www" || board === "app" || board.includes("."))
        return null;
      const parts = url.pathname.split("/").filter(Boolean);
      return parts.length === 0 ? board : null;
    },
    matchPosting() {
      // Breezy's /json list omits full descriptions; individual postings fall
      // back to HTML/browser reads rather than returning an incomplete payload.
      return null;
    },
  },
];

function matchesBoardHost(hosts: readonly string[], hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return hosts.some((pattern) =>
    pattern.startsWith("*.")
      ? lower.endsWith(pattern.slice(1)) && lower.length > pattern.length - 1
      : lower === pattern,
  );
}

/** The object literal a page script assigns to `name`, or null. */
function scriptJson(html: string, name: string): unknown {
  const at = html.indexOf(name);
  if (at < 0) return null;
  const start = html.indexOf("{", at + name.length);
  if (start < 0 || !/^\s*=\s*$/u.test(html.slice(at + name.length, start)))
    return null;
  let depth = 0,
    quoted = false;
  for (let index = start; index < html.length; index++) {
    const char = html[index];
    if (quoted) {
      if (char === "\\") index++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, index + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function decodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment).trim() || null;
  } catch {
    return null;
  }
}

export function publicBoardFeed(url: string) {
  const parsed = URL.parse(url);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return null;
  }
  const adapter = SOURCE_CAPABILITY_RULES.find((rule) =>
    matchesBoardHost(rule.hosts, parsed.hostname),
  );
  if (!adapter) return null;
  let token: string | null;
  if (adapter.matchBoard) {
    token = adapter.matchBoard(parsed);
  } else {
    const parts = parsed.pathname.split("/").filter(Boolean);
    token =
      parts.length === 1 && !parsed.searchParams.has("gh_jid") && parts[0]
        ? decodePathSegment(parts[0])
        : null;
  }
  if (!token) return null;
  return {
    ...adapter,
    url: adapter.endpoint.replace("{board}", encodeURIComponent(token)),
    metadata:
      adapter.metadata?.replace("{board}", encodeURIComponent(token)) ?? null,
  };
}

function matchPublicPosting(url: string) {
  const parsed = URL.parse(url);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const adapter = SOURCE_CAPABILITY_RULES.find((rule) =>
    matchesBoardHost(rule.hosts, host),
  );
  if (!adapter) return null;
  const matched = adapter.matchPosting(parsed);
  if (!matched) return null;
  return { adapter, ...matched };
}

/** True when `url` matches a known structured public ATS single-posting protocol. */
export function hasStructuredAtsPostingAdapter(url: string): boolean {
  return Boolean(matchPublicPosting(url)) || hasAtsPostingDetailAdapter(url);
}

/**
 * Returns the recognized structured employer ATS provider name for a board or
 * posting URL, or null when the URL does not belong to a known ATS adapter.
 */
export function atsProviderForUrl(url: string): string | null {
  return (
    publicBoardFeed(url)?.provider ??
    matchPublicPosting(url)?.adapter.provider ??
    atsProviderForAtsFeedUrl(url)
  );
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const string = (value: unknown): string =>
  typeof value === "string" ? value : "";
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

function formatCountryCode(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) return "";
  if (/^[a-z]{2}$/iu.test(trimmed)) {
    const upper = trimmed.toUpperCase();
    const expanded = regionNames.of(upper);
    return expanded && expanded !== upper ? `${expanded} (${upper})` : upper;
  }
  return trimmed;
}

function formatPostalAddress(value: unknown): string {
  const addr = object(value);
  const postal =
    addr.postalAddress && typeof addr.postalAddress === "object"
      ? object(addr.postalAddress)
      : addr;
  return [
    string(postal.addressLocality),
    string(postal.addressRegion),
    formatCountryCode(string(postal.addressCountry)),
  ]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
}

function extractPostingLocations(job: Record<string, unknown>): {
  jobLocations: string[];
  locationDetails: string[];
  locationHint: string;
  offices: Array<{ name: string; location: string }>;
} {
  const categories = object(job.categories);
  const location = object(job.location);
  const primaryLocation =
    string(location.name) ||
    string(job.location) ||
    string(categories.location);
  const primaryAddress = formatPostalAddress(job.address);

  const offices: Array<{ name: string; location: string }> = [];
  const officeLabels: string[] = [];
  if (Array.isArray(job.offices)) {
    for (const entry of job.offices) {
      const office = object(entry);
      const name = string(office.name).trim();
      const loc = string(office.location).trim();
      if (name || loc) offices.push({ name, location: loc });
      if (name && loc && !loc.toLowerCase().includes(name.toLowerCase())) {
        officeLabels.push(`${name} (${loc})`);
      } else if (loc || name) {
        officeLabels.push(loc || name);
      }
    }
  }

  const secondaryLabels: string[] = [];
  const secondaryLocations: string[] = [];
  if (Array.isArray(job.secondaryLocations)) {
    for (const entry of job.secondaryLocations) {
      const row = object(entry);
      const label = string(row.location).trim();
      if (label) secondaryLocations.push(label);
      const postal = formatPostalAddress(row.address);
      if (
        label &&
        postal &&
        !label.toLowerCase().includes(postal.toLowerCase())
      ) {
        secondaryLabels.push(`${label} (${postal})`);
      } else if (label || postal) {
        secondaryLabels.push(label || postal);
      }
    }
  }

  const allCategoryLocations = Array.isArray(categories.allLocations)
    ? categories.allLocations.map(string)
    : [];

  const countryLabel = formatCountryCode(string(job.country));
  const combined = [
    primaryLocation,
    ...(primaryAddress &&
    (!primaryLocation ||
      !primaryLocation.toLowerCase().includes(primaryAddress.toLowerCase()))
      ? [primaryAddress]
      : []),
    ...allCategoryLocations,
    ...secondaryLabels,
    ...officeLabels,
  ]
    .map((place) => place.trim())
    .filter(Boolean);

  if (
    countryLabel &&
    !combined.some((place) =>
      place
        .toLowerCase()
        .includes((countryLabel.split(" (")[0] ?? countryLabel).toLowerCase()),
    )
  ) {
    combined.push(countryLabel);
  }

  const locationDetails = [...new Set(combined)];
  return {
    jobLocations: [
      ...new Set(
        [primaryLocation, ...allCategoryLocations, ...secondaryLocations]
          .map((place) => place.trim())
          .filter(Boolean),
      ),
    ],
    locationDetails,
    locationHint: locationDetails.join(" / "),
    offices,
  };
}

function extractCustomMetadata(
  job: Record<string, unknown>,
  offices: ReadonlyArray<{ name: string; location: string }>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (Array.isArray(job.metadata)) {
    const custom: Record<string, unknown> = {};
    for (const entry of job.metadata) {
      const item = object(entry);
      const name = string(item.name).trim();
      if (name && item.value !== null && item.value !== undefined) {
        custom[name] = item.value;
      }
    }
    if (Object.keys(custom).length > 0) result.customMetadata = custom;
  }
  if (offices.length > 0) result.offices = offices;
  const workplaceType =
    string(job.workplaceType) || string(job.workplace_type);
  if (workplaceType) result.workplaceType = workplaceType;
  if (typeof job.isRemote === "boolean") result.isRemote = job.isRemote;
  if (string(job.country))
    result.country = formatCountryCode(string(job.country));
  if (Array.isArray(job.departments)) {
    const depts = job.departments
      .map((entry) => string(object(entry).name).trim())
      .filter(Boolean);
    if (depts.length > 0) result.departments = depts;
  }
  if (job.compensation && typeof job.compensation === "object") {
    result.compensation = job.compensation;
  }
  const requisitionId =
    string(job.requisition_id).trim() || string(job.requisitionId).trim();
  if (requisitionId) result.requisitionId = requisitionId;
  const applicationDeadline =
    string(job.application_deadline).trim() ||
    string(job.applicationDeadline).trim() ||
    string(job.deadline_at).trim() ||
    string(job.valid_through).trim() ||
    string(job.validThrough).trim();
  if (applicationDeadline) result.applicationDeadline = applicationDeadline;
  const updatedAt = string(job.updated_at).trim();
  if (updatedAt) result.updatedAt = updatedAt;
  return result;
}

function feedWorkModes(job: Record<string, unknown>): WorkMode[] {
  switch (
    (string(job.workplaceType) || string(job.workplace_type)).toLowerCase()
  ) {
    case "hybrid":
      return ["hybrid"];
    case "remote":
      return ["remote"];
    case "onsite":
    case "on-site":
    case "on_site":
      return ["onsite"];
    default: {
      const modes: WorkMode[] = [];
      if (
        job.isRemote === true ||
        job.remote === true ||
        object(job.location).is_remote === true
      )
        modes.push("remote");
      if (job.hybrid === true) modes.push("hybrid");
      if (job.on_site === true || job.onsite === true) modes.push("onsite");
      return modes;
    }
  }
}

function formatCompensationComponent(entry: unknown): string {
  const item = object(entry);
  const label = (
    string(item.label) ||
    string(item.compensationType) ||
    string(item.summary)
  ).trim();
  const min =
    typeof item.minValue === "number" && Number.isFinite(item.minValue)
      ? String(item.minValue)
      : "";
  const max =
    typeof item.maxValue === "number" && Number.isFinite(item.maxValue)
      ? String(item.maxValue)
      : "";
  const bounds =
    min && max ? (min === max ? min : `${min}–${max}`) : min || max;
  const currency = string(item.currencyCode || item.currency).trim();
  const interval = string(item.interval).trim();
  const valuePart = [
    min && max ? "" : min ? "From" : max ? "Up to" : "",
    currency,
    bounds,
    interval ? `(${interval})` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (label && valuePart) return `${label}: ${valuePart}`;
  return valuePart || label;
}

function formatItemizedCompensation(
  compensation: Record<string, unknown>,
): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  const pushLine = (line: string) => {
    const cleaned = line.trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(cleaned);
  };
  if (Array.isArray(compensation.summaryComponents)) {
    for (const component of compensation.summaryComponents) {
      pushLine(formatCompensationComponent(component));
    }
  }
  if (Array.isArray(compensation.compensationTiers)) {
    for (const tier of compensation.compensationTiers) {
      const tierObj = object(tier);
      const tierTitle = string(tierObj.title).trim();
      const tierParts = Array.isArray(tierObj.components)
        ? tierObj.components
            .map((component) => formatCompensationComponent(component))
            .filter(Boolean)
        : [];
      const tierSummary = string(tierObj.tierSummary).trim();
      if (tierSummary) {
        pushLine(tierTitle ? `${tierTitle}: ${tierSummary}` : tierSummary);
      } else if (tierParts.length > 0) {
        const joined = tierParts.join("; ");
        pushLine(
          tierTitle && tierParts.length > 1
            ? `${tierTitle}: ${joined}`
            : joined,
        );
      }
    }
  }
  return lines;
}

function feedSalary(job: Record<string, unknown>): string | null {
  const rawSalaryObj =
    job.salary && typeof job.salary === "object" ? object(job.salary) : {};
  const range =
    job.salaryRange && typeof job.salaryRange === "object"
      ? object(job.salaryRange)
      : rawSalaryObj;
  const min =
    typeof range.min === "number" && Number.isFinite(range.min)
      ? String(range.min)
      : "";
  const max =
    typeof range.max === "number" && Number.isFinite(range.max)
      ? String(range.max)
      : "";
  const bounds =
    min && max ? (min === max ? min : min + "–" + max) : min || max;
  const interval = (string(range.interval) || string(range.period)).replace(
    /^per-(hour|day|week|month|year)(?:-salary|-wage)?$/u,
    "per $1",
  );
  const amount = bounds
    ? [
        min && max ? "" : min ? "From" : "Up to",
        string(range.currency),
        bounds,
        interval,
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  const compensation = object(job.compensation);
  const note = feedHtmlToPlainText(
    string(job.salaryDescriptionPlain) ||
      string(job.salaryDescription) ||
      string(range.description) ||
      (typeof job.salary === "string" ? job.salary : "") ||
      (typeof job.compensation === "string" ? job.compensation : "") ||
      string(compensation.compensationTierSummary) ||
      string(compensation.scrapeableCompensationSalarySummary),
  );
  const itemized = formatItemizedCompensation(compensation);
  const parts = [amount, note].filter(Boolean);
  if (!parts.length && itemized.length) {
    parts.push(...itemized);
  } else if (parts.length && itemized.length) {
    // Keep non-salary itemized components (e.g. equity/bonus) when a top-level
    // summary omits them, without duplicating the base range or leaking tier IDs.
    const existing = parts.join(" ").toLowerCase();
    for (const line of itemized) {
      const label = line.split(":")[0]?.trim().toLowerCase() ?? "";
      const isBaseOnly =
        label === "base salary" || label === "salary" || label === "";
      if (!isBaseOnly && !existing.includes(label)) {
        parts.push(line);
      }
    }
  }
  return parts.join("\n") || null;
}

function extractPostingBody(job: Record<string, unknown>): string {
  const opening = feedHtmlToPlainText(
    string(job.openingPlain) || string(job.opening),
  );
  const body = feedHtmlToPlainText(
    string(job.content) ||
      string(job.descriptionHtml) ||
      string(job.descriptionPlain) ||
      string(job.description),
  );
  const namedSections = [
    [
      "Requirements",
      feedHtmlToPlainText(string(job.requirements)),
    ],
    [
      string(job.key_responsibilities_header) || "Key responsibilities",
      feedHtmlToPlainText(string(job.key_responsibilities)),
    ],
    [
      string(job.skills_knowledge_expertise_header) ||
        "Skills, knowledge & expertise",
      feedHtmlToPlainText(string(job.skills_knowledge_expertise)),
    ],
    [
      string(job.benefits_header) || "Benefits",
      feedHtmlToPlainText(string(job.benefits)),
    ],
  ]
    .filter(([, content]) => Boolean(content))
    .map(([heading, content]) => [heading, content].filter(Boolean).join("\n"))
    .join("\n\n");
  const sections = [
    Array.isArray(job.lists)
      ? job.lists
          .flatMap((value) => {
            const section = object(value);
            const content = feedHtmlToPlainText(string(section.content));
            return content
              ? [[string(section.text), content].filter(Boolean).join("\n")]
              : [];
          })
          .join("\n\n")
      : "",
    namedSections,
  ]
    .filter(Boolean)
    .join("\n\n");
  const additional = feedHtmlToPlainText(
    string(job.additionalPlain) || string(job.additional),
  );
  // Require substantive primary posting content; supplemental footer/EEO text
  // alone must fall back to a live browser read.
  if (!opening && !body && !sections) return "";
  return [opening, body, sections, additional].filter(Boolean).join("\n\n");
}

function extractStablePublishDate(job: Record<string, unknown>): string | null {
  const publishedAt =
    publicationDate(string(job.first_published)) ??
    publicationDate(string(job.publishedAt)) ??
    publicationDate(string(job.published_at)) ??
    publicationDate(string(job.published_date));
  if (publishedAt) return publishedAt;
  if (typeof job.createdAt === "number" && Number.isFinite(job.createdAt)) {
    return new Date(job.createdAt).toISOString();
  }
  return null;
}

function isProviderBrandName(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return SOURCE_CAPABILITY_RULES.some((rule) => rule.provider === normalized);
}

const BOARD_LIST_CACHE_TTL_MS = 60_000;
type BoardListResponse = {
  payload: unknown;
  finalUrl: string;
  pagesRead: number;
  note?: string;
  catalogIssue?: string;
};
type BoardListCacheEntry = {
  expiresAt: number;
  response: BoardListResponse;
};
type InFlightBoardFetch = {
  promise: Promise<BoardListResponse>;
  waiters: number;
  settled: boolean;
  controller: AbortController;
};
const boardListCaches = new WeakMap<
  object,
  {
    resolved: Map<string, BoardListCacheEntry>;
    inFlight: Map<string, InFlightBoardFetch>;
  }
>();

function raceWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Aborted", "AbortError"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function catalogIssue(
  rows: unknown[],
  data: Record<string, unknown> = {},
): string | undefined {
  const issue = catalogMetadataIssue(data, rows.length);
  if (issue) return issue;
  for (const entry of rows) {
    const row = object(entry);
    if (
      !string(row.title).trim() ||
      !(
        string(row.id).trim() ||
        typeof row.id === "number" ||
        string(row.slug).trim() ||
        string(row.friendly_id).trim() ||
        feedRowUrl(row).trim()
      ) ||
      (row.status !== undefined && typeof row.status !== "string") ||
      (row.isListed !== undefined && typeof row.isListed !== "boolean")
    )
      return "The provider returned a malformed catalog entry.";
  }
  return undefined;
}

async function readBoardList(
  input: ListingSearchReader,
  apiUrl: string,
  adapter: PublicBoardRule,
): Promise<BoardListResponse> {
  const options = {
    signal: input.signal,
    idleTimeoutMs: PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
  };
  const { html, finalUrl } = await input.readPage(apiUrl, options);
  if (
    adapter.tenantOrigin &&
    URL.parse(finalUrl)?.origin !== new URL(apiUrl).origin
  )
    throw new Error("The public catalog redirected to another tenant.");
  const xml = adapter.xml;
  if (!xml) {
    const payload: unknown = JSON.parse(html);
    const rows = adapter.items ? object(payload)[adapter.items] : payload;
    const issue =
      adapter.items && Array.isArray(rows) && !adapter.pageSize
        ? catalogIssue(rows, object(payload))
        : undefined;
    return {
      payload,
      finalUrl,
      pagesRead: 1,
      ...(issue ? { catalogIssue: issue } : {}),
    };
  }
  const url = new URL(apiUrl);
  const rows = xml.rows(parseFeedXml(html), url);
  const issue = catalogIssue(rows);
  if (issue) throw new Error(issue);
  const result: BoardListResponse = { payload: rows, finalUrl, pagesRead: 1 };
  if (xml.alternateDescriptions && rows.some((job) => !job.lists.length)) {
    // Preserve the primary inventory and fill only missing bodies by stable ID.
    const alternate = new URL(xml.alternateDescriptions, url);
    try {
      const page = await input.readPage(alternate.href, options);
      result.pagesRead++;
      const descriptions = new Map(
        xml
          .rows(parseFeedXml(page.html), alternate)
          .map((job) => [job.id, job.lists]),
      );
      for (const job of rows) {
        if (!job.lists.length) job.lists = descriptions.get(job.id) ?? [];
      }
    } catch (error) {
      input.signal?.throwIfAborted();
      result.note = `Additional posting descriptions could not be read (${readFailure(error)}).`;
    }
  }
  return result;
}

async function readBoardListCached(
  input: ListingSearchReader,
  apiUrl: string,
  adapter: PublicBoardRule,
): Promise<BoardListResponse> {
  let state = boardListCaches.get(input.readPage);
  if (!state) {
    state = { resolved: new Map(), inFlight: new Map() };
    boardListCaches.set(input.readPage, state);
  }
  const cacheState = state;
  const now = Date.now();
  const cached = cacheState.resolved.get(apiUrl);
  if (cached && cached.expiresAt > now) {
    return cached.response;
  }
  cacheState.resolved.delete(apiUrl);

  let pending = cacheState.inFlight.get(apiUrl);
  if (!pending) {
    const controller = new AbortController();
    const promise = readBoardList(
      { readPage: input.readPage, signal: controller.signal },
      apiUrl,
      adapter,
    )
      .then((response) => {
        if (!controller.signal.aborted && !response.catalogIssue) {
          cacheState.resolved.set(apiUrl, {
            expiresAt: Date.now() + BOARD_LIST_CACHE_TTL_MS,
            response,
          });
        }
        return response;
      })
      .finally(() => {
        entry.settled = true;
        if (cacheState.inFlight.get(apiUrl)?.promise === promise) {
          cacheState.inFlight.delete(apiUrl);
        }
      });
    // Prevent unhandled rejections when all callers abort before the fetch settles.
    promise.catch(() => undefined);
    const entry: InFlightBoardFetch = {
      promise,
      waiters: 0,
      settled: false,
      controller,
    };
    pending = entry;
    cacheState.inFlight.set(apiUrl, pending);
  }
  pending.waiters += 1;
  try {
    return await raceWithSignal(pending.promise, input.signal);
  } finally {
    pending.waiters -= 1;
    if (pending.waiters <= 0 && !pending.settled) {
      if (cacheState.inFlight.get(apiUrl) === pending) {
        cacheState.inFlight.delete(apiUrl);
      }
      pending.controller.abort();
    }
  }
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
        const applyUrl =
          string(row.applyUrl) || string(row.careers_apply_url);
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
    const categories = object(job.categories);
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

    const { jobLocations, locationDetails, locationHint, offices } =
      extractPostingLocations(job);
    const rawCanonical =
      string(job.absolute_url) ||
      string(job.hostedUrl) ||
      string(job.jobUrl) ||
      string(job.careers_url) ||
      string(job.url);
    const canonicalUrl =
      rawCanonical && /^https?:/u.test(rawCanonical) ? rawCanonical : url;
    const rawApply =
      string(job.applyUrl) || string(job.careers_apply_url) || rawCanonical;
    const applicationUrl =
      rawApply && /^https?:/u.test(rawApply) ? rawApply : url;
    const rawCompany =
      string(job.company_name) ||
      string(object(job.company).name) ||
      hints?.companyHint ||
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
      status: "found",
      posting: {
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
      },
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

function extractEmployerFromTitle(rawTitle: string): string {
  const firstLine = feedHtmlToPlainText(rawTitle).split("\n")[0]?.trim() ?? "";
  if (/^(?:Jobs|Careers)\s+(?:at|@)$/iu.test(firstLine)) return "";
  const prefixMatch = /^(?:Jobs|Careers)\s+(?:at|@)\s+(.+)$/iu.exec(firstLine);
  if (prefixMatch?.[1]) {
    return prefixMatch[1]
      .replace(/\s*[|–-]\s*[^|–-]*(?:Jobs|Careers)\s*$/iu, "")
      .trim();
  }
  return firstLine.replace(/\s*(?:[|–-]\s*)?(?:Jobs|Careers)\s*$/iu, "").trim();
}

function extractEmployerFromHtml(html: string): string {
  const appData = object(scriptJson(html, "window.__appData"));
  const organization = object(appData.organization);
  const orgName = string(organization.name).trim();
  if (orgName && !isProviderBrandName(orgName)) return orgName;
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? "";
  const fromTitle = extractEmployerFromTitle(titleMatch);
  return fromTitle && !isProviderBrandName(fromTitle) ? fromTitle : "";
}

/**
 * The employer name is optional evidence. A hosted board or metadata page
 * that fails must not discard listings its working public feed returned.
 */
async function readFeedEmployer(
  input: ListingSearchReader,
  boardUrl: string,
  metadata: string | null,
): Promise<{
  company: string;
  companyEvidence: string;
  unavailable?: { url: string; outcome: string };
}> {
  const url = metadata ?? boardUrl;
  try {
    if (metadata) {
      const companyEvidence = (
        await input.readPage(metadata, { signal: input.signal })
      ).html;
      const company = string(object(JSON.parse(companyEvidence)).name).trim();
      return {
        company: company && !isProviderBrandName(company) ? company : "",
        companyEvidence,
      };
    }
    const html = (await input.readPage(boardUrl, { signal: input.signal }))
      .html;
    const titleEvidence =
      /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? "";
    const company = extractEmployerFromHtml(html);
    return { company, companyEvidence: titleEvidence || company };
  } catch (error) {
    input.signal?.throwIfAborted();
    return {
      company: "",
      companyEvidence: "",
      unavailable: { url, outcome: readFailure(error) },
    };
  }
}

/**
 * Reads the real employer display name for a public ATS board URL from the
 * board's metadata endpoint (e.g. Greenhouse board JSON) or hosted board page
 * (e.g. Ashby `window.__appData.organization.name` or `<title>`), returning
 * null when unavailable or generic.
 */
export async function readPublicBoardEmployerName(
  input: ListingSearchReader,
  boardUrl: string,
): Promise<string | null> {
  const feed = publicBoardFeed(boardUrl);
  if (!feed) return null;
  const { company } = await readFeedEmployer(input, boardUrl, feed.metadata);
  const trimmed = company.trim();
  return trimmed && !isProviderBrandName(trimmed) ? trimmed : null;
}

/**
 * When the provider's own page for this board failed, read one hosted posting
 * page so each card carries what the hosted pages answered, not a guess. If
 * that page fails too, the provider's embed mode for the same posting is the
 * working page and form, and it names the employer.
 */
async function hostedPageEvidence(
  input: ListingSearchReader,
  unavailable: { url: string; outcome: string },
  rule: PublicBoardRule,
  sample: { url: string; id: string },
) {
  let posting = "loaded";
  let embedded: {
    company: string;
    careersPage: string | null;
    url: string;
  } | null = null;
  try {
    await input.readPage(sample.url, { signal: input.signal });
  } catch (error) {
    input.signal?.throwIfAborted();
    posting = `answered ${readFailure(error)}`;
    if (rule.embedded && sample.id) {
      const url = rule.embedded.url(sample.url);
      try {
        const page = await input.readPage(url, { signal: input.signal });
        const facts = rule.embedded.read(page.html, sample.id);
        if (facts) embedded = { ...facts, url };
      } catch {
        input.signal?.throwIfAborted();
      }
    }
  }
  const careers = embedded?.careersPage
    ? ` The employer's own careers page, as the provider names it: ${embedded.careersPage}.`
    : "";
  // No clock in card text: it keys screening and stored card evidence, so the
  // same observation on a later search must not look like a changed card.
  return {
    embedded,
    card: (cardUrl: string) =>
      embedded && rule.embedded
        ? `Provider hosted page check when this listing was collected: ${unavailable.url} answered ${unavailable.outcome}; sampled posting page ${sample.url} ${posting}. The provider serves this board's postings and application forms in its embed mode, so this listing links there instead of its hosted page ${cardUrl}.${careers}`
        : `Provider hosted page check when this listing was collected: ${unavailable.url} answered ${unavailable.outcome}; sampled posting page ${sample.url} ${posting}. This listing was read from the provider's public job feed.`,
    note: `The provider page ${unavailable.url} answered ${unavailable.outcome}, so the employer name was not read from it; listings were read from the public job feed. A sampled hosted posting page ${sample.url} ${posting}.${embedded ? ` The provider's embed mode served that posting at ${embedded.url} and named the employer ${embedded.company}; each listing links its page and application form there.${careers}` : ""}`,
  };
}

function formatMetadataValue(
  raw: unknown,
  seen: WeakSet<object> = new WeakSet(),
): string {
  if (typeof raw === "string") return raw.replace(/\s+/gu, " ").trim();
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  if (Array.isArray(raw)) {
    if (seen.has(raw)) return "";
    seen.add(raw);
    try {
      return raw
        .map((entry) => formatMetadataValue(entry, seen))
        .filter(Boolean)
        .join(", ");
    } finally {
      seen.delete(raw);
    }
  }
  if (raw && typeof raw === "object") {
    if (seen.has(raw)) return "";
    seen.add(raw);
    try {
      const record = raw as Record<string, unknown>;
      const entries = Object.entries(record).filter(
        ([, value]) => value !== null && value !== undefined,
      );
      if (!entries.length) return "";
      const nonIdEntries = entries.filter(
        ([key]) => !/^(?:id|uuid)$/iu.test(key),
      );
      const effective = nonIdEntries.length ? nonIdEntries : entries;
      const onlyEntry = effective.length === 1 ? effective[0] : undefined;
      if (onlyEntry) {
        const [onlyKey, onlyValue] = onlyEntry;
        if (/^(?:name|label|title|value|text)$/iu.test(onlyKey)) {
          return formatMetadataValue(onlyValue, seen);
        }
      }
      return effective
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, value]) => {
          const formatted = formatMetadataValue(value, seen);
          return formatted ? `${key}: ${formatted}` : "";
        })
        .filter(Boolean)
        .join(", ");
    } finally {
      seen.delete(raw);
    }
  }
  return "";
}

function formatCustomMetadataLines(job: Record<string, unknown>): string[] {
  if (!Array.isArray(job.metadata)) return [];
  const lines: string[] = [];
  for (const entry of job.metadata) {
    const item = object(entry);
    const name = string(item.name).trim();
    const raw = item.value;
    if (!name || raw === null || raw === undefined) continue;
    const formatted = formatMetadataValue(raw);
    if (formatted) lines.push(`${name}: ${formatted}`);
  }
  return lines;
}

function formatFeedCardText(input: {
  title: string;
  company: string;
  locationHint: string;
  workModes: readonly WorkMode[];
  workplaceType: string;
  department: string;
  team: string;
  employmentType: string;
  stablePublishedAt: string | null;
  applicationDeadline: string;
  salaryText: string | null;
  customMetadataLines: readonly string[];
  additional: string;
  hasListingText: boolean;
}): string {
  const title = input.title.trim();
  const lines: string[] = [title];
  const seen = new Set<string>([title.toLowerCase()]);
  const push = (line: string) => {
    const cleaned = line.trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(cleaned);
  };
  if (input.company) {
    push(`Company: ${input.company}`);
  }
  if (input.locationHint) {
    push(`Location: ${input.locationHint}`);
  }
  const workModeLabel =
    input.workplaceType.trim() || input.workModes.join(", ");
  if (workModeLabel) {
    push(`Work mode: ${workModeLabel}`);
  }
  if (input.department) {
    push(`Department: ${input.department}`);
  }
  if (
    input.team &&
    input.team.toLowerCase() !== input.department.toLowerCase()
  ) {
    push(`Team: ${input.team}`);
  }
  if (input.employmentType) {
    push(`Employment type: ${input.employmentType}`);
  }
  if (input.stablePublishedAt) {
    const isoDay = /^\d{4}-\d{2}-\d{2}/u.exec(input.stablePublishedAt)?.[0];
    if (isoDay) push(`Posted: ${isoDay}`);
  }
  if (input.applicationDeadline) {
    push(`Application deadline: ${input.applicationDeadline}`);
  }
  if (input.salaryText) {
    const salaryLine = input.salaryText
      .split("\n")
      .map((part) => part.trim())
      .filter(Boolean)
      .join(" — ");
    if (salaryLine) push(`Compensation: ${salaryLine}`);
  }
  for (const metaLine of input.customMetadataLines) {
    push(metaLine);
  }
  if (!input.hasListingText && input.additional) {
    push(input.additional);
  }
  return lines.join("\n");
}

/** The provider's hosted posting page for one feed row. */
const feedRowUrl = (job: Record<string, unknown>): string =>
  string(job.absolute_url) ||
  string(job.hostedUrl) ||
  string(job.jobUrl) ||
  string(job.careers_url) ||
  string(job.url);

function openingFields(job: Record<string, unknown>) {
  return {
    title: string(job.title) || string(job.text) || string(job.name),
    url:
      feedRowUrl(job),
    locationHint: extractPostingLocations(job).locationHint,
    salaryText: feedSalary(job),
    postedAt: extractStablePublishDate(job),
  };
}

/** Read a sample of other advertised roles from the same public board as a posting. */
export function employerOpeningsFeed(url: string) {
  const match = matchPublicPosting(url);
  if (!match) return null;
  const { adapter, board, postingId } = match;
  return {
    provider: adapter.provider,
    endpoint: adapter.endpoint.replace("{board}", encodeURIComponent(board)),
    parse(payload: unknown) {
      const rows = adapter.items ? object(payload)[adapter.items] : payload;
      if (!Array.isArray(rows))
        throw new Error("Unexpected public board response.");
      const openings = rows
        .map(object)
        .filter((job) => job.isListed !== false && String(job.id) !== postingId)
        .map(openingFields)
        .filter((role) => role.title && role.url && role.url !== url);
      return {
        openings,
        partial: adapter.pageSize > 0 && rows.length >= adapter.pageSize,
      };
    },
  };
}

async function feedCards(
  rows: readonly unknown[],
  source: { id: string; label: string },
  { company: boardCompany }: Awaited<ReturnType<typeof readFeedEmployer>>,
  adapter: PublicBoardRule,
  signal?: AbortSignal,
): Promise<ListingCard[]> {
  const { provider, listsOnlyActiveOpenings } = adapter;
  const result: ListingCard[] = [];
  let sliceStart = performance.now();
  let processed = 0;
  for (const row of rows) {
    const job = object(row);
    if (job.isListed === false) continue;
    const status = string(job.status).toLowerCase();
    if (status && status !== "published") continue;
    if (
      processed > 0 &&
      performance.now() - sliceStart >= FEED_CARDS_YIELD_BUDGET_MS
    ) {
      await yieldFeedParsingTurn();
      signal?.throwIfAborted();
      sliceStart = performance.now();
    }
    processed += 1;
    const categories = object(job.categories);
    const rawRowCompany = (
      string(job.company_name) || string(object(job.company).name)
    ).trim();
    const company =
      rawRowCompany && (adapter.xml || !isProviderBrandName(rawRowCompany))
        ? rawRowCompany
        : boardCompany;
    const title = (
      string(job.title) ||
      string(job.text) ||
      string(job.name)
    ).trim();
    const url = feedRowUrl(job);
    const { jobLocations, locationDetails, locationHint, offices } =
      extractPostingLocations(job);
    const extraLocationDetails = locationDetails.filter(
      (label) => !jobLocations.includes(label),
    );
    const metadata = extractCustomMetadata(job, offices);
    const salaryText = feedSalary(job);
    const postedAt = extractStablePublishDate(job);
    const workModes = feedWorkModes(job);
    const department =
      string(job.department).trim() ||
      string(categories.department).trim() ||
      (Array.isArray(job.departments)
        ? job.departments
            .map((entry) => string(object(entry).name).trim())
            .filter(Boolean)
            .join(", ")
        : "");
    const team = string(job.team).trim() || string(categories.team).trim();
    const employmentType =
      string(job.employmentType).trim() ||
      string(job.employment_type_text).trim() ||
      string(job.employment_type).trim() ||
      string(job.employment_type_code).trim() ||
      string(object(job.type).name).trim() ||
      string(categories.commitment).trim();
    const opening = feedHtmlToPlainText(
      string(job.openingPlain) || string(job.opening),
    );
    const namedSections = [
      ["Requirements", feedHtmlToPlainText(string(job.requirements))],
      [
        string(job.key_responsibilities_header) || "Key responsibilities",
        feedHtmlToPlainText(string(job.key_responsibilities)),
      ],
      [
        string(job.skills_knowledge_expertise_header) ||
          "Skills, knowledge & expertise",
        feedHtmlToPlainText(string(job.skills_knowledge_expertise)),
      ],
      [
        string(job.benefits_header) || "Benefits",
        feedHtmlToPlainText(string(job.benefits)),
      ],
    ]
      .filter(([, content]) => Boolean(content))
      .map(([heading, content]) => [heading, content].filter(Boolean).join("\n"))
      .join("\n\n");
    const sections = [
      Array.isArray(job.lists)
        ? job.lists
            .flatMap((value) => {
              const section = object(value);
              const content = feedHtmlToPlainText(string(section.content));
              return content
                ? [[string(section.text), content].filter(Boolean).join("\n")]
                : [];
            })
            .join("\n\n")
        : "",
      namedSections,
    ]
      .filter(Boolean)
      .join("\n\n");
    const body = feedHtmlToPlainText(
      string(job.content) ||
        string(job.descriptionHtml) ||
        string(job.descriptionPlain) ||
        string(job.description),
    );
    const additional = feedHtmlToPlainText(
      string(job.additionalPlain) || string(job.additional),
    );
    // Header and footer text alone are a card. Read the posting itself.
    const listingText =
      body || sections
        ? [title, locationHint, opening, body, sections, additional]
            .filter(Boolean)
            .join("\n\n")
        : undefined;
    if (!title || !url || !/^https?:/u.test(url))
      throw new Error("Provider returned an invalid listing URL or title.");
    const applicationDeadline =
      string(job.application_deadline).trim() ||
      string(job.applicationDeadline).trim() ||
      string(job.valid_through).trim() ||
      string(job.validThrough).trim();
    const text = formatFeedCardText({
      title,
      company,
      locationHint,
      workModes,
      workplaceType: string(job.workplaceType),
      department,
      team,
      employmentType,
      stablePublishedAt: postedAt,
      applicationDeadline,
      salaryText,
      customMetadataLines: formatCustomMetadataLines(job),
      additional,
      hasListingText: Boolean(listingText),
    });
    result.push({
      url,
      title,
      text,
      ...(locationHint ? { locationHint } : {}),
      ...(postedAt ? { postedAt } : {}),
      ...(listsOnlyActiveOpenings ? { listsOnlyActiveOpenings: true } : {}),
      ...(listingText ? { listingText } : {}),
      cardFingerprint: fingerprint(title.trim().toLowerCase()),
      ...(listingText && company
        ? {
            providerFacts: {
              company,
              location: locationHint,
              workModes,
              employmentType: employmentType || null,
              salaryText,
              applyUrl:
                string(job.applyUrl) ||
                string(job.careers_apply_url) ||
                null,
              postedAt,
              facts: {
                atsProvider: provider,
                employerPosting: {
                  pageUrl: url,
                  title,
                  jobLocations,
                  company,
                  ...(typeof job.id === "string" || typeof job.id === "number"
                    ? { sourceJobId: String(job.id) }
                    : {}),
                  ...(extraLocationDetails.length
                    ? { locationDetails: extraLocationDetails }
                    : {}),
                  ...(workModes.length ? { workModes } : {}),
                  ...(employmentType ? { employmentType } : {}),
                  ...(salaryText ? { salaryText } : {}),
                  ...(postedAt ? { postedAt } : {}),
                  ...(Object.keys(metadata).length ? { metadata } : {}),
                },
              },
            },
          }
        : {}),
      sourceId: source.id,
      sourceLabel: source.label,
      ...(typeof job.id === "string" || typeof job.id === "number"
        ? { sourceJobId: String(job.id) }
        : {}),
    });
  }
  return result;
}

/** The first inventory request, distinct from the employer's hosted page. */
export function publicBoardFeedUrl(url: string): string | null {
  return atsFeedEndpoint(url) ?? publicBoardFeed(url)?.url ?? null;
}

/** True when the URL belongs to a recognized active-openings ATS board adapter. */
export function listsOnlyActiveOpeningsForUrl(url: string): boolean {
  if (isActiveOpeningsAtsFeedUrl(url)) return true;
  return publicBoardFeed(url)?.listsOnlyActiveOpenings === true;
}

/**
 * True when a board or individual posting URL belongs to a recognized
 * active-openings ATS adapter whose live catalog only lists open requisitions.
 */
export function isActiveOpeningsListingUrl(url: string): boolean {
  if (listsOnlyActiveOpeningsForUrl(url)) return true;
  if (isActiveOpeningsAtsPostingUrl(url)) return true;
  return matchPublicPosting(url)?.adapter.listsOnlyActiveOpenings === true;
}

export async function collectPublicFeed(
  input: ListingSearchReader & {
    source: { id: string; label: string; url: string };
    onPage?: (cards: ListingCard[]) => Promise<void> | void;
    pageLog?: IndexPageLog;
    postedWithinCutoffMs?: number | null;
    postedWithinDays?: number | null;
    depth?: "quick" | "thorough";
    knownUrls?: (
      urls: readonly string[],
    ) => readonly string[] | Promise<readonly string[]>;
    seenUrls?: (
      cards: readonly ListingCard[],
    ) => readonly string[] | Promise<readonly string[]>;
    decideUndatedPagination?: (checkpoint: {
      progress: PaginationProgressFact;
      latestPageCards: readonly UndatedPaginationPageSample[];
      currentUrl: string;
      nextUrls: readonly string[];
    }) => Promise<UndatedPaginationDecision | null>;
  },
): Promise<SourceInventory | null> {
  const ats = await collectAtsFeed(input);
  if (ats) return ats;
  const feed = publicBoardFeed(input.source.url);
  if (!feed) return null;
  const cards = new Map<string, ListingCard>();
  const seenInRun = new Set<string>();
  const tracker = createPaginationWindowTracker({
    ...(input.postedWithinCutoffMs !== undefined
      ? { postedWithinCutoffMs: input.postedWithinCutoffMs }
      : {}),
    ...(input.postedWithinDays !== undefined
      ? { postedWithinDays: input.postedWithinDays }
      : {}),
    ...(input.depth ? { depth: input.depth } : {}),
    ...(feed.listsOnlyActiveOpenings ? { listsOnlyActiveOpenings: true } : {}),
  });
  let employer: Awaited<ReturnType<typeof readFeedEmployer>> | undefined;
  let hostedPages: Awaited<ReturnType<typeof hostedPageEvidence>> | undefined;
  let pagesRead = 0;
  let resumed = false;
  const feedNotes: string[] = [];
  let next: string | null = feed.url;
  let incomplete: string | null = null;
  let cutShort = false;
  let stoppedAtBoundary = false;
  let stopNote: string | null = null;
  try {
    while (next) {
      input.signal?.throwIfAborted();
      const current: string = next;
      const earlier = input.pageLog?.links(current);
      if (earlier) {
        resumed = true;
        next = earlier[0] ?? null;
        continue;
      }
      const page = await readBoardList(input, current, feed);
      pagesRead += page.pagesRead;
      if (page.note) feedNotes.push(page.note);
      if (page.catalogIssue) {
        incomplete = page.catalogIssue;
        cutShort = true;
      }
      const payload = page.payload;
      const rows = feed.items ? object(payload)[feed.items] : payload;
      if (!Array.isArray(rows))
        throw new Error("Provider feed did not return a jobs array.");
      // XML names the employer in each position or the enclosing channel.
      if (feed.xml && rows.every((row) => string(object(row).company_name))) {
        employer = { company: "", companyEvidence: "" };
      }
      if (rows.length && !employer) {
        employer = await readFeedEmployer(
          input,
          input.source.url,
          feed.metadata,
        );
        pagesRead++;
        const sample = rows
          .map(object)
          .filter((row) => row.isListed !== false)
          .map((row) => ({
            url: feedRowUrl(row),
            id:
              typeof row.id === "string" || typeof row.id === "number"
                ? String(row.id)
                : "",
          }))
          .find(({ url }) => /^https?:/u.test(url));
        if (employer.unavailable && sample) {
          hostedPages = await hostedPageEvidence(
            input,
            employer.unavailable,
            feed,
            sample,
          );
          pagesRead += hostedPages.embedded ? 2 : 1;
          if (hostedPages.embedded)
            employer = { ...employer, company: hostedPages.embedded.company };
        }
      }
      const embed = hostedPages?.embedded ? feed.embedded : undefined;
      const pageCards = employer
        ? (
            await feedCards(
              rows,
              input.source,
              employer,
              feed,
              input.signal,
            )
          ).map((card) => {
            if (!hostedPages) return card;
            const text = `${card.text}\n${hostedPages.card(card.url)}`;
            if (!embed) return { ...card, text };
            // The hosted page answers 404; the embed page is the posting a
            // person can open. Saved jobs still match by the provider's id.
            const url = embed.url(card.url);
            const facts = card.providerFacts?.facts;
            const posting = facts?.employerPosting;
            return {
              ...card,
              url,
              text,
              ...(card.providerFacts
                ? {
                    providerFacts: {
                      ...card.providerFacts,
                      applyUrl: embed.url(
                        card.providerFacts.applyUrl ?? card.url,
                      ),
                      facts: {
                        ...facts,
                        ...(posting && typeof posting === "object"
                          ? { employerPosting: { ...posting, pageUrl: url } }
                          : {}),
                      },
                    },
                  }
                : {}),
            };
          })
        : [];
      const freshRaw = pageCards.filter((card) => !seenInRun.has(card.url));
      if (pageCards.length && !freshRaw.length) {
        incomplete = "The provider returned a page of listings already read.";
        break;
      }
      for (const card of freshRaw) seenInRun.add(card.url);
      let knownSet: Set<string> | undefined;
      if (
        input.depth === "quick" &&
        (input.knownUrls || input.seenUrls) &&
        pageCards.length > 0
      ) {
        const urls = pageCards.map((card) => card.url);
        const [knownList, seenList] = await Promise.all([
          input.knownUrls ? input.knownUrls(urls) : [],
          input.seenUrls ? input.seenUrls(pageCards) : [],
        ]);
        knownSet = new Set([...knownList, ...seenList]);
      }
      const evaluation = tracker.evaluatePage(pageCards, knownSet);
      const keepUrls = new Set(evaluation.keepCards.map((card) => card.url));
      const freshCards = freshRaw.filter((card) => keepUrls.has(card.url));
      if (freshCards.length) await input.onPage?.(freshCards);
      for (const card of evaluation.keepCards) cards.set(card.url, card);
      let nextCursor: string | null = null;
      if (feed.pageSize && rows.length === feed.pageSize) {
        const pageUrl = new URL(current);
        const offset = Number(pageUrl.searchParams.get("skip"));
        pageUrl.searchParams.set("skip", String(offset + rows.length));
        nextCursor = pageUrl.href;
      }
      // Record the true outgoing cursor even on a boundary stop so a later
      // Thorough pass reusing pageLog continues cleanly past the stopped page.
      if (seenInRun.size || resumed)
        input.pageLog?.record(current, current, nextCursor ? [nextCursor] : []);
      if (evaluation.stopReason) {
        stoppedAtBoundary = true;
        stopNote = evaluation.stopNote;
        next = null;
      } else if (
        nextCursor &&
        evaluation.isUndatedPage &&
        input.decideUndatedPagination &&
        evaluation.progress.consecutiveUndatedPages >=
          UNDATED_PAGINATION_CHECK_CADENCE &&
        evaluation.progress.consecutiveUndatedPages %
          UNDATED_PAGINATION_CHECK_CADENCE ===
          0
      ) {
        const decision = await invokeUndatedPaginationCheck(
          input.decideUndatedPagination,
          {
            progress: evaluation.progress,
            latestPageCards: pageCards.slice(0, 30).map((card) => ({
              title: card.title,
              ...(card.locationHint ? { location: card.locationHint } : {}),
            })),
            currentUrl: current,
            nextUrls: [nextCursor],
          },
        );
        if (decision && !decision.continue) {
          stoppedAtBoundary = true;
          stopNote = decision.reason;
          next = null;
        } else {
          next = nextCursor;
        }
      } else {
        next = nextCursor;
      }
    }
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof UndatedPaginationCheckpointError) throw error;
    if (!seenInRun.size && !resumed) throw error;
    incomplete =
      (error instanceof Error ? error.message : String(error)) ||
      "The next provider page could not be read.";
    cutShort = true;
  }
  const outsideWindowCount = tracker.outsideWindowCount;
  const complete =
    !incomplete && (seenInRun.size > 0 || outsideWindowCount > 0 || resumed);
  return {
    cards: [...cards.values()],
    lane: "http",
    provider: feed.provider,
    pagesRead,
    complete,
    ...(resumed ? { resumed: true } : {}),
    requiresBrowser: !complete,
    ...(cutShort ? { cutShort: true } : {}),
    ...(outsideWindowCount > 0 ? { outsideWindowCount } : {}),
    ...(stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
    ...(feed.listsOnlyActiveOpenings ? { listsOnlyActiveOpenings: true } : {}),
    notes: [
      `${cards.size} listings collected from the public provider feed; ${complete ? (stoppedAtBoundary ? "pagination stopped early" : "all reported listings covered") : (incomplete ?? "coverage incomplete: no listings were read")}.`,
      ...(stopNote ? [stopNote] : []),
      ...feedNotes,
      ...(hostedPages
        ? [hostedPages.note]
        : employer?.unavailable
          ? [
              `The provider page ${employer.unavailable.url} answered ${employer.unavailable.outcome}, so the employer name was not read from it.`,
            ]
          : []),
    ],
  };
}
