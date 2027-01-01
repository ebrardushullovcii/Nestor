import { htmlToPlainText } from "../html/html-to-text";
import { readDeclaredJsonFeed } from "./declared-json-feed";
import { publicationDate } from "../shared/posting-dates";

/**
 * A page can declare a syndication or alternate feed of itself
 * (`<link rel="alternate" type="application/atom+xml|rss+xml|feed+json|json">`).
 * When that feed describes this page (or publishes same-origin structured job
 * records for it), its entries are the page's own published list, read without
 * a browser.
 */
export function declaredFeedUrls(html: string, pageUrl: string): string[] {
  const urls = new Set<string>();
  for (const [tag] of html.matchAll(/<link\b[^>]*>/giu)) {
    const rel = attribute(tag, "rel")?.toLowerCase().split(/\s+/u) ?? [];
    const type = attribute(tag, "type")?.toLowerCase().trim() ?? "";
    const href = attribute(tag, "href");
    if (
      !rel.includes("alternate") ||
      !/^application\/(?:(?:rss|atom)\+xml|feed\+json|json)$/u.test(type) ||
      !href
    )
      continue;
    const url = URL.parse(decodeEntities(href), pageUrl);
    if (url && (url.protocol === "https:" || url.protocol === "http:"))
      urls.add(url.href);
  }
  return [...urls];
}

export interface DeclaredFeedEntry {
  title: string;
  url: string;
  summary: string;
  postedAt: string | null;
  companyHint?: string;
  locationHint?: string;
  sourceJobId?: string;
  listingText?: string;
}

/**
 * Reads an RSS, Atom, JSON Feed, or structured job-list JSON document.
 * Returns null when the body is not a readable feed.
 * `pages` are the HTML pages the feed explicitly says it syndicates.
 */
export function readDeclaredFeed(
  body: string,
  feedUrl: string,
): { pages: string[]; entries: DeclaredFeedEntry[] } | null {
  const root = /<(feed|rss|rdf:RDF)\b[^>]*>/iu.exec(body)?.[1];
  if (!root || !body.includes(`</${root}>`)) {
    return readDeclaredJsonFeed(body, feedUrl);
  }
  const atom = root.toLowerCase() === "feed";
  const entryTag = atom ? "entry" : "item";
  const entryPattern = new RegExp(
    `<${entryTag}\\b[^>]*>([\\s\\S]*?)</${entryTag}>`,
    "giu",
  );
  const head = body.replace(entryPattern, "");
  const pages = atom
    ? atomLinks(head).flatMap((link) =>
        link.rel === "alternate" ? [resolve(link.href, feedUrl)] : [],
      )
    : [...head.matchAll(/<link\b[^>]*>([\s\S]*?)<\/link>/giu)].map((match) =>
        resolve(text(match[1] ?? ""), feedUrl),
      );
  const entries: DeclaredFeedEntry[] = [];
  for (const match of body.matchAll(entryPattern)) {
    const entry = match[1] ?? "";
    const title = text(element(entry, "title"));
    const href = atom
      ? atomLinks(entry).find((link) => link.rel === "alternate")?.href
      : text(element(entry, "link")) || text(element(entry, "guid"));
    const url = href ? resolve(href, feedUrl) : "";
    if (!title || !/^https?:/u.test(url)) continue;
    entries.push({
      title,
      url,
      summary: htmlToPlainText(
        text(
          element(entry, atom ? "summary" : "description") ||
            element(entry, "content"),
        ),
      ),
      postedAt: publicationDate(
        text(
          element(entry, atom ? "published" : "pubDate") ||
            element(entry, "updated"),
        ),
      ),
    });
  }
  // An item without a usable link or title still proves the feed isn't
  // empty. Leave that page to the browser when no entries could be read.
  if (!entries.length && new RegExp(`<${entryTag}\\b`, "iu").test(body))
    return null;
  return { pages: pages.filter((page) => /^https?:/u.test(page)), entries };
}

/** True when the feed names this page (scheme, `www.` and a final slash aside). */
export function feedDescribesPage(
  pages: readonly string[],
  pageUrls: readonly string[],
): boolean {
  const key = (url: string) => {
    const parsed = URL.parse(url);
    return parsed
      ? `${parsed.hostname.toLowerCase().replace(/^www\./u, "")}${parsed.pathname.replace(/\/+$/u, "")}${parsed.search}`
      : url;
  };
  const wanted = new Set(pageUrls.map(key));
  return pages.some((page) => wanted.has(key(page)));
}

function atomLinks(xml: string): Array<{ rel: string; href: string }> {
  return [...xml.matchAll(/<link\b[^>]*\/?>/giu)].flatMap(([tag]) => {
    const href = attribute(tag, "href");
    return href
      ? [
          {
            rel: attribute(tag, "rel")?.toLowerCase().trim() || "alternate",
            href: decodeEntities(href),
          },
        ]
      : [];
  });
}

function element(xml: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return (
    new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)</${escaped}>`, "iu").exec(
      xml,
    )?.[1] ?? ""
  );
}

function text(value: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/u.exec(value);
  return decodeEntities(cdata ? (cdata[1] ?? "") : value).trim();
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(
    `\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "iu",
  ).exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

export function resolve(href: string, base: string): string {
  return URL.parse(href.trim(), base)?.href ?? "";
}

function decodeEntities(value: string): string {
  const character = (code: number) =>
    code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
  return value
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) =>
      character(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/gu, (_, dec: string) => character(Number(dec)))
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, "&");
}
