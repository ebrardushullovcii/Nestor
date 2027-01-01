import type { FeedElement } from "./feed-xml";
import { string } from "./feed-values";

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

export interface XmlBoard {
  provider: string;
  hosts: string[];
  path: string;
  boardPath: RegExp;
  postingPath: RegExp;
  rows(root: FeedElement, url: URL): XmlBoardJob[];
  alternateDescriptions?: string;
}

export interface PublicBoardRule {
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

/** The object literal a page script assigns to `name`, or null. */
export function scriptJson(html: string, name: string): unknown {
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

export function decodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment).trim() || null;
  } catch {
    return null;
  }
}

/** The provider's hosted posting page for one feed row. */
export const feedRowUrl = (job: Record<string, unknown>): string =>
  string(job.absolute_url) ||
  string(job.hostedUrl) ||
  string(job.jobUrl) ||
  string(job.careers_url) ||
  string(job.url);
