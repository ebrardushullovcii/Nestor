import type { ListingCard } from "@nestor/contracts";
import { cleanListingText, readListingHtml } from "./read-listing-html";
import type { InventoryPage } from "./inventory-page";
import { addEvidence } from "./inventory-page";
import { htmlToPlainText } from "./html-to-text";
import { publishedWorkFacts } from "./job-posting-facts";
import { publicationDate } from "../shared/posting-dates";
import { fingerprint } from "../shared/job-identity";

/** Read literal JSON arrays, never execute a site's JavaScript. */
function embeddedJobs(script: string): Record<string, unknown>[] {
  const jobs: Record<string, unknown>[] = [];
  for (const match of script.matchAll(
    /\b(?:const|var|let)\s+[\w$]+\s*=\s*(?=\[)/gu,
  )) {
    const start = match.index + match[0].length;
    let depth = 0,
      quoted = false,
      escaped = false;
    for (let at = start; at < script.length; at++) {
      const c = script[at];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "[") depth++;
      else if (c === "]" && --depth === 0) {
        try {
          const rows: unknown = JSON.parse(script.slice(start, at + 1));
          if (Array.isArray(rows))
            for (const row of rows)
              if (
                row &&
                typeof row === "object" &&
                "title" in row &&
                ("internal_job_id" in row ||
                  "employmentType" in row ||
                  "openings" in row)
              )
                jobs.push(row as Record<string, unknown>);
        } catch {
          /* Non-JSON application code needs the browser. */
        }
        break;
      }
    }
  }
  return jobs;
}

function collectJobPostings(
  value: unknown,
  published: Record<string, unknown>[],
): void {
  if (Array.isArray(value)) {
    for (const item of value) collectJobPostings(item, published);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if ([record["@type"]].flat().includes("JobPosting")) published.push(record);
  for (const item of Object.values(record)) collectJobPostings(item, published);
}

/** Vacancies written into the page's own scripts as plain data. */
export function readEmbeddedJobs(page: InventoryPage) {
  for (const script of page.document.scripts) {
    for (const job of embeddedJobs(script.body)) {
      const address =
        job.absolute_url ?? job.jobUrl ?? job.hostedUrl ?? job.href;
      if (typeof job.title !== "string" || typeof address !== "string")
        continue;
      let href: string;
      try {
        href = new URL(address, page.url).href;
      } catch {
        continue;
      }
      if (!/^https?:/u.test(href)) continue;
      const listingText = cleanListingText(
        htmlToPlainText(
          typeof job.content === "string"
            ? job.content
            : typeof job.description === "string"
              ? job.description
              : "",
        ),
      );
      const workFacts = JSON.stringify({
        ...publishedWorkFacts(job),
        location: job.location,
        locations: job.locations,
        secondaryLocations: job.secondaryLocations,
      });
      if (workFacts !== "{}")
        addEvidence(page, href, `Embedded listing: ${workFacts}`);
      if (!listingText) continue;
      page.cards.set(href, {
        url: href,
        title: job.title,
        text: [job.title, ...(page.inventoryEvidence.get(href) ?? [])].join(
          "\n\n",
        ),
        listingText,
        postedAtObservedAt: page.postedAtObservedAt,
        sourceId: page.source.id,
        sourceLabel: page.source.label,
        cardFingerprint: fingerprint(job.title.trim().toLowerCase()),
        sourceJobId:
          typeof job.id === "string" || typeof job.id === "number"
            ? String(job.id)
            : href,
      });
    }
  }
}

/** Vacancies the page publishes as JobPosting records. */
export function readPublishedJobs(page: InventoryPage) {
  const published: Record<string, unknown>[] = [];
  for (const script of page.document.scripts.filter(
    (script) => script.type === "application/ld+json",
  )) {
    try {
      collectJobPostings(JSON.parse(script.body), published);
    } catch {
      /* Malformed published data does not prevent visible-card reading. */
    }
  }
  for (const job of published) {
    if (typeof job.title !== "string") continue;
    // Only a page's one record is the page itself. Several records without
    // their own addresses are vacancies this reader cannot link.
    if (typeof job.url !== "string" && published.length > 1) {
      page.unlinked++;
      continue;
    }
    let href: string;
    try {
      href = new URL(typeof job.url === "string" ? job.url : page.url, page.url)
        .href;
    } catch {
      continue;
    }
    if (!/^https?:/u.test(href)) continue;
    // Keep the work fields on their own attributed metadata line so a repeat
    // read can retain a changed restriction even when the duties are identical.
    const workFacts = publishedWorkFacts(job);
    const otherFacts = { ...job };
    if (Object.keys(workFacts).length) {
      addEvidence(
        page,
        href,
        `Inventory JobPosting: ${JSON.stringify(workFacts)}`,
      );
      for (const key of Object.keys(workFacts)) delete otherFacts[key];
    }
    addEvidence(
      page,
      href,
      `Published JobPosting:\n${JSON.stringify(otherFacts)}`,
    );
    const identifier =
      job.identifier && typeof job.identifier === "object"
        ? (job.identifier as Record<string, unknown>).value
        : job.identifier;
    const label = typeof job.datePosted === "string" ? job.datePosted : "";
    const datePosted = publicationDate(label);
    const card: ListingCard = {
      url: href,
      title: job.title,
      text: [...page.inventoryEvidence.get(href)!].join("\n\n"),
      cardFingerprint: fingerprint(job.title.trim().toLowerCase()),
      sourceId: page.source.id,
      sourceLabel: page.source.label,
      postedAtObservedAt: page.postedAtObservedAt,
      ...(datePosted
        ? { postedAt: datePosted }
        : label
          ? { postedAtText: label }
          : {}),
      ...(typeof identifier === "string" || typeof identifier === "number"
        ? { sourceJobId: String(identifier) }
        : {}),
      ...(published.length === 1 &&
      (href === page.url || readListingHtml(page.html, job.title).detailHeading)
        ? { listingPage: { html: page.html, finalUrl: page.url } }
        : {}),
    };
    page.publishedCards.set(href, card);
    page.cards.set(href, card);
  }
}
