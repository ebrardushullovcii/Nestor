import { object, string } from "./feed-values";
import {
  atsFeedEndpoint,
  atsProviderForAtsFeedUrl,
  hasAtsPostingDetailAdapter,
  isActiveOpeningsAtsFeedUrl,
  isActiveOpeningsAtsPostingUrl,
} from "./ats-boards";
import {
  type PublicBoardRule,
  decodePathSegment,
  scriptJson,
} from "./board-rule";
import { PERSONIO, TEAMTAILOR } from "./providers/xml-boards";
import { PINPOINT, RECRUITEE, BREEZY } from "./providers/tenant-boards";

/** A board whose host runs the same public feed in more than one region. */
function regionalBoard(
  provider: string,
  host: string,
  api: string,
): PublicBoardRule {
  return {
    provider,
    hosts: [host],
    endpoint: `https://${api}/v0/postings/{board}?mode=json&limit=250&skip=0`,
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
        apiUrl: `https://${api}/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`,
        boardMode: "single",
      };
    },
  };
}

/** Provider protocols live here; orchestration never contains individual board rules. */
export const SOURCE_CAPABILITY_RULES: readonly PublicBoardRule[] = [
  PERSONIO,
  TEAMTAILOR,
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
  regionalBoard("lever", "jobs.lever.co", "api.lever.co"),
  regionalBoard("lever", "jobs.eu.lever.co", "api.eu.lever.co"),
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
  PINPOINT,
  RECRUITEE,
  BREEZY,
];

function matchesBoardHost(hosts: readonly string[], hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return hosts.some((pattern) =>
    pattern.startsWith("*.")
      ? lower.endsWith(pattern.slice(1)) && lower.length > pattern.length - 1
      : lower === pattern,
  );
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

export function matchPublicPosting(url: string) {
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

export type MatchedPosting = NonNullable<ReturnType<typeof matchPublicPosting>>;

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
