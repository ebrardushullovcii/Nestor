import {
  atsFeedEndpoint,
  atsProviderForAtsFeedUrl,
  hasAtsPostingDetailAdapter,
  isActiveOpeningsAtsFeedUrl,
  isActiveOpeningsAtsPostingUrl,
} from "./ats-boards";
import { type PublicBoardRule, decodePathSegment } from "./board-rule";
import { PERSONIO, TEAMTAILOR } from "./providers/xml-boards";
import { GREENHOUSE } from "./providers/greenhouse";
import { LEVER, LEVER_EU } from "./providers/lever";
import { ASHBY } from "./providers/ashby";
import { PINPOINT, RECRUITEE, BREEZY } from "./providers/tenant-boards";

/** Provider protocols live here; orchestration never contains individual board rules. */
export const BOARD_RULES: readonly PublicBoardRule[] = [
  PERSONIO,
  TEAMTAILOR,
  GREENHOUSE,
  LEVER,
  LEVER_EU,
  ASHBY,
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
  const adapter = BOARD_RULES.find((rule) =>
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
  const adapter = BOARD_RULES.find((rule) =>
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
