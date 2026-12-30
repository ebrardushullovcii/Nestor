import type { readSourcePageHtml } from "@nestor/browser-agent";
import {
  jobSamples,
  type SourceJob,
  type SourcePageLink,
} from "./source-probe-evidence";
import {
  hasStructuredAtsPostingAdapter,
  listsOnlyActiveOpeningsForUrl,
} from "@nestor/browser-agent/public-board-feed";
import { publishedWorkFacts } from "@nestor/browser-agent/listing-detail-extraction";
import { canonicalJobSiteUrl } from "@nestor/contracts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatJsonLdLocation(node: Record<string, unknown>): string | null {
  const locationType =
    typeof node.jobLocationType === "string" ? node.jobLocationType : "";
  const rawLocation = node.jobLocation;
  const entries = Array.isArray(rawLocation)
    ? rawLocation
    : rawLocation
      ? [rawLocation]
      : [];
  const parts: string[] = [];
  for (const entry of entries) {
    if (typeof entry === "string") {
      if (entry.trim()) parts.push(entry.trim());
      continue;
    }
    const loc = asRecord(entry);
    if (!loc) continue;
    const label = jsonLdAddressLabel(loc);
    if (label) parts.push(label);
    else if (typeof loc.name === "string" && loc.name.trim()) {
      parts.push(loc.name.trim());
    }
  }
  const requirements = node.applicantLocationRequirements;
  if (requirements || /telecommute/iu.test(locationType)) {
    const regions = (
      Array.isArray(requirements) ? requirements : [requirements]
    )
      .map((item) => (typeof item === "string" ? item : asRecord(item)?.name))
      .filter(
        (name): name is string => typeof name === "string" && !!name.trim(),
      );
    if (/telecommute/iu.test(locationType))
      parts.unshift(
        regions.length ? `Remote (${regions.join(", ")})` : "Remote",
      );
    else if (regions.length)
      parts.push(`Applicant location requirements: ${regions.join(", ")}`);
  }
  return parts.length > 0 ? parts.join("; ") : null;
}

// Keep the original record for the listing reader without copying every
// publisher field into the Assistant's index of openings.
export const publishedRecords = new WeakMap<
  SourceJob,
  Record<string, unknown>
>();

function collectJsonLdJobPostings(
  value: unknown,
  out: SourceJob[],
  itemUrl?: string,
): void {
  if (!value) return;
  if (Array.isArray(value)) {
    for (const entry of value) collectJsonLdJobPostings(entry, out);
    return;
  }
  const node = asRecord(value);
  if (!node) return;
  const rawType = node["@type"];
  const types = Array.isArray(rawType)
    ? rawType.filter((item): item is string => typeof item === "string")
    : typeof rawType === "string"
      ? [rawType]
      : [];
  if (types.some((type) => type.toLowerCase() === "jobposting")) {
    rememberJsonLdJob(node, out, itemUrl);
  }
  if (node.item)
    collectJsonLdJobPostings(
      node.item,
      out,
      typeof node.url === "string" ? node.url : undefined,
    );
  for (const key of ["@graph", "mainEntity", "itemListElement"])
    if (node[key]) collectJsonLdJobPostings(node[key], out);
}

/** Extracts factual schema.org JobPosting items from HTML JSON-LD blocks when present. */
export function extractJsonLdJobSamples(html: string, pageUrl?: string) {
  const postings: SourceJob[] = [];
  const scriptPattern =
    /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/giu;
  for (const match of html.matchAll(scriptPattern)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      collectJsonLdJobPostings(parsed, postings);
    } catch {
      // Ignore malformed JSON-LD blocks on external pages.
    }
  }
  for (const item of postings) {
    if (!item.url || !pageUrl) continue;
    try {
      const { href } = new URL(item.url, pageUrl);
      item.url = canonicalJobSiteUrl(href) ? href : null;
    } catch {
      item.url = null;
    }
  }
  return jobSamples(postings, postings.length || null);
}

export async function pageEvidence(html: string, url: string) {
  const samples = extractJsonLdJobSamples(html, url);
  const { readSourcePageHtml } = await import("@nestor/browser-agent");
  const { inventory, links, controls } = readSourcePageHtml(html, url);
  // A link to a provider is evidence about that destination, not the host
  // page's identity. Do not fetch it or merge its board with the input site.
  const published = new Map(samples.sampleJobs.map((job) => [job.url, job]));
  const destinations = new Map<string, SourcePageLink>();
  const remember = (item: SourcePageLink) => {
    if (
      item.url === url ||
      published.has(item.url) ||
      !canonicalJobSiteUrl(item.url)
    )
      return;
    const previous = destinations.get(item.url);
    if (previous) {
      if (!previous.label) previous.label = item.label;
      if (!previous.context && item.context) previous.context = item.context;
      return;
    }
    if (hasStructuredAtsPostingAdapter(item.url))
      item.providerTarget = "posting";
    else if (listsOnlyActiveOpeningsForUrl(item.url))
      item.providerTarget = "board";
    destinations.set(item.url, item);
  };
  rememberCards(inventory.cards, published, remember);
  const portals = new Set(inventory.portals);
  for (const { url, label } of links) {
    if (portals.has(url)) remember({ kind: "portal", label, url });
  }
  for (const entry of inventory.directoryEntries)
    remember({ kind: "directory", ...entry });
  for (const { label, url, frame, context } of links) {
    const record = published.get(url);
    if (record && context) record.pageContext ??= context;
    remember({
      kind: frame ? "iframe" : "link",
      label,
      url,
      ...(context ? { context } : {}),
    });
  }
  const pageLinks = [...destinations.values()].sort(
    (a, b) => Number(!!b.providerTarget) - Number(!!a.providerTarget),
  );
  return {
    ...jobSamples(samples.sampleJobs, samples.sampleJobCount),
    pageLinks,
    pageControls: controls,
  };
}

function jsonLdAddressLabel(loc: Record<string, unknown>) {
  const addr = asRecord(loc.address) ?? loc;
  return [
    typeof addr.addressLocality === "string" ? addr.addressLocality : "",
    typeof addr.addressRegion === "string" ? addr.addressRegion : "",
    typeof addr.addressCountry === "string"
      ? addr.addressCountry
      : typeof asRecord(addr.addressCountry)?.name === "string"
        ? String(asRecord(addr.addressCountry)?.name)
        : "",
  ]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
}
function rememberJsonLdJob(
  node: Record<string, unknown>,
  out: SourceJob[],
  itemUrl: string | undefined,
) {
  const title = typeof node.title === "string" ? node.title.trim() : "";
  if (title) {
    const company =
      asRecord(node.hiringOrganization)?.name ?? node.hiringOrganization;
    const identifier = asRecord(node.identifier)?.value ?? node.identifier;
    const workFacts = publishedWorkFacts(node);
    const page = asRecord(node.mainEntityOfPage);
    const address = [
      node.url,
      itemUrl,
      page?.url,
      page?.["@id"],
      node.mainEntityOfPage,
      node["@id"],
    ].find(
      (value): value is string =>
        typeof value === "string" &&
        !!value.trim() &&
        !value.trim().startsWith("#"),
    );
    const job: SourceJob = {
      title,
      ...(Object.keys(workFacts).length ? { workFacts } : {}),
      ...(typeof identifier === "number" || typeof identifier === "string"
        ? { sourceJobId: String(identifier) }
        : {}),
      location: formatJsonLdLocation(node),
      ...(typeof node.description === "string" && node.description.trim()
        ? { description: node.description }
        : {}),
      company: typeof company === "string" ? company : null,
      url: address?.trim() ?? null,
      postedAt: typeof node.datePosted === "string" ? node.datePosted : null,
      ...(typeof node.validThrough === "string" && node.validThrough.trim()
        ? { validThrough: node.validThrough.trim() }
        : {}),
    };
    publishedRecords.set(job, node);
    out.push(job);
  }
}
function rememberCards(
  cards: ReturnType<typeof readSourcePageHtml>["inventory"]["cards"],
  published: Map<string | null, SourceJob>,
  remember: (item: SourcePageLink) => void,
) {
  for (const card of cards) {
    const record = published.get(card.url);
    if (record) {
      record.location ??= card.locationHint ?? null;
      record.company ??= card.companyHint ?? null;
      record.postedAt ??= card.postedAt ?? null;
      if (card.sourceJobId) record.sourceJobId ??= card.sourceJobId;
      continue;
    }
    remember({
      kind: "inventory_card",
      url: card.url,
      label: card.title,
      ...(card.sourceJobId ? { sourceJobId: card.sourceJobId } : {}),
      ...(card.listingText ? { listingText: card.listingText } : {}),
      ...(card.companyHint ? { companyHint: card.companyHint } : {}),
      ...(card.locationHint ? { locationHint: card.locationHint } : {}),
      ...(card.postedAt ? { postedAt: card.postedAt } : {}),
      ...(card.text !== card.title ? { context: card.text } : {}),
    });
  }
}
