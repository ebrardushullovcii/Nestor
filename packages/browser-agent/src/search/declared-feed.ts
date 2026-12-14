import { htmlToPlainText } from "./listing-detail-extraction";
import { publicationDate } from "./posting-date";

/**
 * A page can declare a syndication feed of itself
 * (`<link rel="alternate" type="application/atom+xml">`). When that feed in
 * turn names the same page as the HTML page it syndicates, its entries are the
 * page's own published list, read without a browser.
 */
export function declaredFeedUrls(html: string, pageUrl: string): string[] {
  const urls = new Set<string>();
  for (const [tag] of html.matchAll(/<link\b[^>]*>/giu)) {
    const rel = attribute(tag, "rel")?.toLowerCase().split(/\s+/u) ?? [];
    const type = attribute(tag, "type")?.toLowerCase().trim() ?? "";
    const href = attribute(tag, "href");
    if (
      !rel.includes("alternate") ||
      !/^application\/(?:rss|atom)\+xml$/u.test(type) ||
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
}

/**
 * Reads an RSS or Atom document. Returns null when the body is not a feed.
 * `pages` are the HTML pages the feed says it syndicates (feed-level links).
 */
export function readDeclaredFeed(
  body: string,
  feedUrl: string,
): { pages: string[]; entries: DeclaredFeedEntry[] } | null {
  const atom = /<feed\b[^>]*>/iu.test(body);
  const rss = !atom && /<(?:rss|rdf:RDF)\b[^>]*>/iu.test(body);
  if (!atom && !rss) return null;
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

function resolve(href: string, base: string): string {
  return URL.parse(href.trim(), base)?.href ?? "";
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/gu, (_, dec: string) =>
      String.fromCodePoint(Number(dec)),
    )
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, "&");
}
