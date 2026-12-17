import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { htmlToPlainText } from "./listing-detail-extraction";
import { publicationDate } from "./posting-date";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function formatJsonSalary(row: Record<string, unknown>): string {
  const min =
    typeof row.salary_min === "number" &&
    Number.isFinite(row.salary_min) &&
    row.salary_min > 0
      ? row.salary_min
      : null;
  const max =
    typeof row.salary_max === "number" &&
    Number.isFinite(row.salary_max) &&
    row.salary_max > 0
      ? row.salary_max
      : null;
  if (min !== null && max !== null) {
    return min === max ? `${min}` : `${min}–${max}`;
  }
  if (min !== null) return `From ${min}`;
  if (max !== null) return `Up to ${max}`;
  return nonEmptyString(row.salary);
}

function parseJsonPostedAt(row: Record<string, unknown>): string | null {
  for (const field of [
    row.date,
    row.date_published,
    row.published_at,
    row.publishedAt,
    row.published,
    row.created_at,
    row.createdAt,
    row.date_modified,
  ]) {
    const raw = nonEmptyString(field);
    if (!raw) continue;
    const parsed = publicationDate(raw);
    if (parsed) return parsed;
  }
  if (
    typeof row.epoch === "number" &&
    Number.isFinite(row.epoch) &&
    row.epoch > 1_000_000_000 &&
    row.epoch < 100_000_000_000
  ) {
    return new Date(row.epoch * 1000).toISOString();
  }
  return null;
}

function readDeclaredJsonFeed(
  body: string,
  feedUrl: string,
): { pages: string[]; entries: DeclaredFeedEntry[] } | null {
  const trimmed = body.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }

  // Standard JSON Feed v1 / v1.1 (https://jsonfeed.org/version/1.1)
  if (
    isRecord(parsed) &&
    typeof parsed.version === "string" &&
    /^https?:\/\/jsonfeed\.org\/version\//iu.test(parsed.version) &&
    Array.isArray(parsed.items)
  ) {
    const home = nonEmptyString(parsed.home_page_url);
    const pages = home
      ? [resolve(home, feedUrl)].filter((page) => /^https?:/u.test(page))
      : [];
    const entries: DeclaredFeedEntry[] = [];
    for (const item of parsed.items) {
      if (!isRecord(item)) continue;
      const title = nonEmptyString(item.title);
      const href =
        nonEmptyString(item.url) || nonEmptyString(item.external_url);
      const url = href ? resolve(href, feedUrl) : "";
      if (!title || !/^https?:/u.test(url)) continue;
      const rawBody =
        nonEmptyString(item.content_text) ||
        nonEmptyString(item.content_html) ||
        nonEmptyString(item.summary);
      const summary = htmlToPlainText(rawBody);
      entries.push({
        title,
        url,
        summary,
        postedAt: parseJsonPostedAt(item),
        ...(typeof item.id === "string" || typeof item.id === "number"
          ? { sourceJobId: String(item.id) }
          : {}),
      });
    }
    if (!entries.length && parsed.items.length > 0) return null;
    return { pages, entries };
  }

  // Generic structured job-list JSON alternate feed (array or object container).
  let rows: unknown[] | null = null;
  const pages: string[] = [];
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else if (isRecord(parsed)) {
    for (const key of [
      "jobs",
      "positions",
      "openings",
      "vacancies",
      "postings",
      "listings",
      "items",
      "data",
    ]) {
      if (Array.isArray(parsed[key])) {
        rows = parsed[key] as unknown[];
        break;
      }
    }
    for (const pageKey of ["home_page_url", "page_url", "link", "url"]) {
      const candidate = nonEmptyString(parsed[pageKey]);
      if (!candidate) continue;
      const resolved = resolve(candidate, feedUrl);
      if (/^https?:/u.test(resolved)) pages.push(resolved);
    }
  }
  if (!rows) return null;

  const entries: DeclaredFeedEntry[] = [];
  for (const item of rows) {
    if (!isRecord(item)) continue;
    const title =
      nonEmptyString(item.title) ||
      nonEmptyString(item.position) ||
      nonEmptyString(item.name);
    const rawHref =
      nonEmptyString(item.url) ||
      nonEmptyString(item.job_url) ||
      nonEmptyString(item.jobUrl) ||
      nonEmptyString(item.absolute_url) ||
      nonEmptyString(item.hostedUrl) ||
      nonEmptyString(item.link) ||
      nonEmptyString(item.apply_url) ||
      nonEmptyString(item.applyUrl);
    if (!title && !rawHref) continue;
    const url = rawHref ? resolve(rawHref, feedUrl) : "";
    if (!title || !/^https?:/u.test(url)) continue;

    const companyHint =
      nonEmptyString(item.company) ||
      nonEmptyString(item.company_name) ||
      (isRecord(item.company) ? nonEmptyString(item.company.name) : "");
    const locationHint =
      nonEmptyString(item.location) ||
      (isRecord(item.location) ? nonEmptyString(item.location.name) : "");
    const salaryLine = formatJsonSalary(item);
    const hasVacancySignal = Boolean(
      nonEmptyString(item.position) ||
        companyHint ||
        locationHint ||
        salaryLine ||
        nonEmptyString(item.apply_url) ||
        nonEmptyString(item.applyUrl) ||
        nonEmptyString(item.employment_type) ||
        nonEmptyString(item.employmentType) ||
        nonEmptyString(item.job_type) ||
        nonEmptyString(item.workplaceType) ||
        nonEmptyString(item.work_mode),
    );
    if (!hasVacancySignal) continue;

    const tags = Array.isArray(item.tags)
      ? item.tags.map(nonEmptyString).filter(Boolean)
      : [];
    const currency =
      nonEmptyString(item.salary_currency) || nonEmptyString(item.salaryCurrency);
    const period =
      nonEmptyString(item.salary_period) || nonEmptyString(item.salaryPeriod);
    const employment =
      nonEmptyString(item.employment_type) ||
      nonEmptyString(item.employmentType) ||
      nonEmptyString(item.job_type);
    const workplace =
      nonEmptyString(item.workplaceType) || nonEmptyString(item.work_mode);
    const applyHref =
      nonEmptyString(item.apply_url) || nonEmptyString(item.applyUrl);
    const applyUrl =
      applyHref && sanitizeRecordedUrl(resolve(applyHref, feedUrl));
    const description = htmlToPlainText(
      nonEmptyString(item.description) ||
        nonEmptyString(item.content_html) ||
        nonEmptyString(item.content) ||
        nonEmptyString(item.descriptionPlain) ||
        nonEmptyString(item.content_text),
    );
    const teaser = htmlToPlainText(nonEmptyString(item.summary));
    const metaLines = [
      companyHint ? `Company: ${companyHint}` : "",
      locationHint ? `Location: ${locationHint}` : "",
      employment ? `Employment: ${employment}` : "",
      workplace ? `Work mode: ${workplace}` : "",
      salaryLine ? `Salary: ${salaryLine}` : "",
      currency ? `Salary currency: ${currency}` : "",
      period ? `Salary period: ${period}` : "",
      tags.length ? `Tags: ${tags.join(", ")}` : "",
      applyUrl && applyUrl !== url ? `Apply: ${applyUrl}` : "",
      teaser && teaser !== description ? teaser : "",
    ].filter(Boolean);
    // A feed summary is card evidence, even if it happens to be long.
    // Leave a missing body to the detail reader.
    const summary = metaLines.join("\n");
    const listingText = description
      ? [title, ...metaLines, description].filter(Boolean).join("\n\n")
      : undefined;
    const sourceJobId =
      typeof item.id === "string" || typeof item.id === "number"
        ? String(item.id)
        : undefined;

    entries.push({
      title,
      url,
      summary,
      postedAt: parseJsonPostedAt(item),
      ...(companyHint ? { companyHint } : {}),
      ...(locationHint ? { locationHint } : {}),
      ...(sourceJobId ? { sourceJobId } : {}),
      ...(listingText ? { listingText } : {}),
    });
  }
  if (!entries.length) return null;
  return { pages: [...new Set(pages)], entries };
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
  const character = (code: number) =>
    code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
  return value
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) =>
      character(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/gu, (_, dec: string) =>
      character(Number(dec)),
    )
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, "&");
}
