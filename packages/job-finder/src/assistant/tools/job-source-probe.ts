import type { AssistantHandleStore, AssistantTurnSession } from "../tool-kit";
import {
  atsProviderForUrl,
  collectPublicFeed,
  hasStructuredAtsPostingAdapter,
  listsOnlyActiveOpeningsForUrl,
  probeStructuredAtsPosting,
  publicBoardFeedUrl,
  readPublicBoardEmployerName,
} from "@nestor/browser-agent/public-board-feed";
import {
  extractListingDetailFromHtml,
  htmlToPlainText,
  publishedWorkFacts,
} from "@nestor/browser-agent/listing-detail-extraction";
import { createConnectionIdleTimeout } from "@nestor/core";
import { normalizeJobIdentityUrl } from "@nestor/job-list-policy/identity";
import {
  DiscoveryPageReadError,
  JobPostingSchema,
  JobSiteSchema,
  canonicalJobSiteUrl,
  jobSiteLabel,
  siteComparisonKey,
  type JobDiscoveryTarget,
  type JobPosting,
  type ListingSearchReader,
} from "@nestor/contracts";
import { collectPublicProviderJobs } from "../../job-sites/public-provider-collection";
import { inferSourceIntelligenceFromTarget } from "../../job-sites/workspace-source-intelligence";

interface SourceJob {
  title: string;
  /** Published body retained separately from the list of openings. */
  description?: string;
  location: string | null;
  url: string | null;
  company: string | null;
  postedAt?: string | null;
  validThrough?: string | null;
  department?: string | null;
  employmentType?: string | null;
  /** Visible row accompanying a published record at the same address. */
  pageContext?: string;
  workFacts?: Record<string, unknown>;
  sourceJobId?: string;
  unverified?: boolean;
}

interface SourcePageLink {
  kind: "inventory_card" | "portal" | "directory" | "link" | "iframe";
  url: string;
  label: string;
  context?: string;
  companyHint?: string;
  locationHint?: string;
  postedAt?: string;
  providerTarget?: "posting" | "board";
  sourceJobId?: string;
  listingText?: string;
}

export interface ProbeEvidence {
  reusedThisTurn?: boolean;
  evidence: "feed" | "page" | null;
  /** True when evidence came from a public ATS feed that only serves active openings. */
  activeFeedVerified?: boolean;
  feed?: {
    url: string | null;
    statusCode: number | null;
    warning: string | null;
  };
  sampleJobs: SourceJob[];
  pageLinks?: SourcePageLink[];
  pageControls?: string[];
  htmlTruncated?: boolean;
  url: string;
  canonicalUrl: string | null;
  reachable: boolean;
  statusCode: number | null;
  detectedProvider: string | null;
  sampleJobCount: number | null;
  sampleTitles: string[];
  sampleLocations: string[];
  antiBotDetected: boolean;
  antiBotReason: string | null;
  error: string | null;
}

export interface JobSourceProbeResult extends ProbeEvidence {
  alreadyAdded: boolean;
  existingUrls: string[];
}

interface ProbedSourceFacts {
  canonicalUrl: string;
  detectedProvider: string | null;
  sampleJobCount: number | null;
}

const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
const DEFAULT_PROBE_CONCURRENCY = 6;
const PROBE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const STRONG_ANTI_BOT_BODY_PATTERNS: readonly {
  reason: string;
  pattern: RegExp;
}[] = [
  {
    reason: "body:cloudflare-challenge-platform",
    pattern: /\/cdn-cgi\/challenge-platform\b/iu,
  },
  {
    reason: "body:cloudflare-challenge-form",
    pattern: /\bid=["'](?:challenge-form|cf-chl-[^"']*)["']/iu,
  },
  {
    reason: "body:datadome-captcha",
    pattern: /geo\.captcha-delivery\.com/iu,
  },
  { reason: "body:perimeterx-captcha", pattern: /\bpx-captcha\b/iu },
  {
    reason: "body:challenge-title",
    pattern:
      /<title[^>]*>[^<]*(?:just a moment|attention required|access denied|robot check|verify you are human|security check|one more step)[^<]*<\/title>/iu,
  },
];

const BLOCKED_STATUS_ANTI_BOT_PATTERNS: readonly {
  reason: string;
  pattern: RegExp;
}[] = [
  ...STRONG_ANTI_BOT_BODY_PATTERNS,
  {
    reason: "body:cloudflare-turnstile",
    pattern: /challenges\.cloudflare\.com\/turnstile/iu,
  },
  { reason: "body:cloudflare-turnstile", pattern: /\bcf-turnstile\b/iu },
  { reason: "body:datadome", pattern: /\bdatadome\b/iu },
  { reason: "body:verify-human", pattern: /\bverify you are human\b/iu },
  {
    reason: "body:enable-js-cookies",
    pattern: /\benable javascript and cookies to continue\b/iu,
  },
  { reason: "body:checking-browser", pattern: /\bchecking your browser\b/iu },
  {
    reason: "body:security-check",
    pattern: /\bplease complete the security check\b/iu,
  },
  { reason: "body:hcaptcha", pattern: /\bhcaptcha\b/iu },
  { reason: "body:recaptcha", pattern: /\bg-recaptcha\b/iu },
];

// The host already owns one handle store per conversation. Expire facts
// with that conversation, without evicting earlier URLs from a large batch.
const probeCacheByConversation = new WeakMap<
  AssistantHandleStore,
  Map<string, ProbedSourceFacts>
>();

export function rememberProbedJobSources(
  handles: AssistantHandleStore,
  results: readonly JobSourceProbeResult[],
): void {
  const bucket =
    probeCacheByConversation.get(handles) ??
    new Map<string, ProbedSourceFacts>();
  probeCacheByConversation.set(handles, bucket);
  for (const item of results) {
    if (!item.canonicalUrl) continue;
    const facts: ProbedSourceFacts = {
      canonicalUrl: item.canonicalUrl,
      detectedProvider: item.detectedProvider,
      sampleJobCount: item.sampleJobCount,
    };
    bucket.set(item.canonicalUrl, facts);
    bucket.set(canonicalJobSiteUrl(item.url) ?? item.url, facts);
  }
}

export function lookupProbedJobSource(
  handles: AssistantHandleStore,
  url: string,
): ProbedSourceFacts | null {
  return (
    probeCacheByConversation
      .get(handles)
      ?.get(canonicalJobSiteUrl(url) ?? url) ?? null
  );
}

function buildProbeTarget(
  canonicalUrl: string,
  boardLabel?: string | null,
): JobDiscoveryTarget {
  return {
    id: "probe_candidate",
    label: boardLabel?.trim() || jobSiteLabel(canonicalUrl),
    startingUrl: canonicalUrl,
    enabled: true,
    adapterKind: "auto",
    customInstructions: null,
    instructionStatus: "missing",
    validatedInstructionId: null,
    draftInstructionId: null,
    lastDebugRunId: null,
    lastVerifiedAt: null,
    staleReason: null,
  };
}

/** Source-generic provider key resolved via the existing capability rules. */
export function detectProviderKeyForUrl(canonicalUrl: string): string | null {
  const intelligence = inferSourceIntelligenceFromTarget({
    target: buildProbeTarget(canonicalUrl),
    currentArtifact: null,
  });
  return intelligence.provider?.key ?? atsProviderForUrl(canonicalUrl);
}

/** Only collapse provider host aliases for the same feed and same page.
 * The provider identifier alone can describe a whole platform or tenant. */
export function providerBoardKeyForUrl(url: string): string | null {
  const canonical = canonicalJobSiteUrl(url);
  if (!canonical) return null;
  const { provider } = inferSourceIntelligenceFromTarget({
    target: buildProbeTarget(canonical),
    currentArtifact: null,
  });
  if (!provider?.publicApiUrlTemplate) return null;
  const page = new URL(canonical);
  page.hostname = "alias.invalid";
  return JSON.stringify([
    siteComparisonKey(provider.publicApiUrlTemplate),
    siteComparisonKey(page.href),
  ]);
}

function composeAbortSignals(
  first: AbortSignal,
  second?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  if (!second) {
    return { signal: first, cleanup: () => undefined };
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (first.aborted || second.aborted) {
    controller.abort();
    return { signal: controller.signal, cleanup: () => undefined };
  }
  first.addEventListener("abort", abort, { once: true });
  second.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      first.removeEventListener("abort", abort);
      second.removeEventListener("abort", abort);
    },
  };
}

function jobSamples(sampleJobs: SourceJob[], sampleJobCount: number | null) {
  return {
    sampleJobCount,
    sampleJobs,
    sampleTitles: [...new Set(sampleJobs.map((job) => job.title))],
    sampleLocations: [
      ...new Set(
        sampleJobs.flatMap((job) =>
          job.location && job.location.toLowerCase() !== "unknown"
            ? [job.location]
            : [],
        ),
      ),
    ],
  };
}

// Careers pages can put the entire list after large styles or hydration data.
// Keep reporting connection progress through the last chunk.
async function readPageText(
  response: Response,
  onProgress: () => void,
): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      onProgress();
      if (chunk.done) return text + decoder.decode();
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function detectAntiBotResponse(
  statusCode: number,
  headers: Headers,
  body: string,
): { detected: boolean; reason: string | null } {
  const cfMitigated = headers.get("cf-mitigated")?.toLowerCase() ?? "";
  if (cfMitigated.includes("challenge")) {
    return { detected: true, reason: "header:cf-mitigated" };
  }
  const blockedStatus =
    statusCode === 403 || statusCode === 429 || statusCode === 503;
  if (blockedStatus && headers.get("x-datadome")) {
    return { detected: true, reason: "header:x-datadome" };
  }
  const patterns = blockedStatus
    ? BLOCKED_STATUS_ANTI_BOT_PATTERNS
    : STRONG_ANTI_BOT_BODY_PATTERNS;
  for (const entry of patterns) {
    if (entry.pattern.test(body)) {
      return { detected: true, reason: entry.reason };
    }
  }
  return { detected: false, reason: null };
}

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
    const addr = asRecord(loc.address) ?? loc;
    const label = [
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
const publishedRecords = new WeakMap<SourceJob, Record<string, unknown>>();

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
function extractJsonLdJobSamples(html: string, pageUrl?: string) {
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

async function pageEvidence(html: string, url: string) {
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
  for (const card of inventory.cards) {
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

function sourceKeys(url: string) {
  const board = providerBoardKeyForUrl(url);
  return board ? [siteComparisonKey(url), board] : [siteComparisonKey(url)];
}

type PublicRead = (
  kind: "feed" | "page" | "probe",
  url: string,
  load: () => Promise<ProbeEvidence>,
) => Promise<ProbeEvidence>;

// A session belongs to one turn. The conversation's handles outlive it.
// Store public observations only, before matching against the person's sites.
const turnReads = new WeakMap<
  AssistantTurnSession,
  Map<string, Promise<ProbeEvidence>>
>();

function researchReader(
  session: AssistantTurnSession,
  refresh: boolean,
): PublicRead {
  const reads =
    turnReads.get(session) ?? new Map<string, Promise<ProbeEvidence>>();
  turnReads.set(session, reads);
  const refreshed = new Set<string>();
  return async (kind, url, load) => {
    const key = `${kind}:${url}`;
    const prior = reads.get(key);
    if (prior && (!refresh || refreshed.has(key))) {
      return { ...(await prior), reusedThisTurn: true };
    }
    refreshed.add(key);
    const pending = load();
    reads.set(key, pending);
    let result: ProbeEvidence | undefined;
    try {
      result = await pending;
      return result;
    } finally {
      // A failed or superseded request must never displace a newer refresh.
      if (
        reads.get(key) === pending &&
        (!result?.reachable ||
          result.antiBotDetected ||
          result.feed?.warning ||
          session.signal.aborted ||
          (kind !== "probe" && result.evidence !== kind))
      )
        reads.delete(key);
    }
  };
}

type ProbeJobSourcesUrlHandler = (input: {
  rawUrl: string;
  canonicalUrl: string;
  signal?: AbortSignal | undefined;
}) => Promise<ProbeEvidence>;

interface ProbeInput {
  read?: PublicRead | undefined;
  rawUrl: string;
  boardLabel?: string | null | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
  probeUrl?: ProbeJobSourcesUrlHandler | undefined;
  /** Only a deliberate save requests records. Keep them out of probe JSON. */
  selection?: Map<string, JobPosting | null>;
}

function createFetchFeedReader(
  timeoutMs: number,
  signal?: AbortSignal,
): ListingSearchReader {
  return {
    ...(signal ? { signal } : {}),
    readPage: async (url, options) => {
      const timeout = createConnectionIdleTimeout(
        options?.idleTimeoutMs ?? timeoutMs,
      );
      const composed = composeAbortSignals(
        timeout.signal,
        options?.signal ?? signal,
      );
      try {
        const jsonBody = options?.jsonQuery;
        const hasBody = Boolean(jsonBody);
        const response = await fetch(url, {
          method: hasBody ? "POST" : "GET",
          redirect: "follow",
          signal: composed.signal,
          headers: {
            Accept:
              "application/json, text/html, application/xhtml+xml;q=0.9, */*;q=0.8",
            "User-Agent": PROBE_USER_AGENT,
            ...(hasBody ? { "Content-Type": "application/json" } : {}),
          },
          ...(jsonBody ? { body: JSON.stringify(jsonBody) } : {}),
        });
        timeout.progress();
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new DiscoveryPageReadError(
            response.status,
            response.url || url,
          );
        }
        const html = await readPageText(response, timeout.progress);
        return { html, finalUrl: response.url || url };
      } finally {
        composed.cleanup();
        timeout.cleanup();
      }
    },
  };
}

async function probePublicAtsFeed(
  input: ProbeInput & { canonicalUrl: string },
): Promise<ProbeEvidence | null> {
  const target = buildProbeTarget(input.canonicalUrl, input.boardLabel);
  const intelligence = inferSourceIntelligenceFromTarget({
    target,
    currentArtifact: null,
  });
  const provider = intelligence.provider;
  if (!provider || provider.apiAvailability !== "available") {
    if (!listsOnlyActiveOpeningsForUrl(input.canonicalUrl)) {
      return null;
    }
    const endpoint =
      publicBoardFeedUrl(input.canonicalUrl) ?? input.canonicalUrl;
    const collectAdapterFeed = async (): Promise<ProbeEvidence> => {
      try {
        const inventory = await collectPublicFeed({
          ...createFetchFeedReader(input.timeoutMs, input.signal),
          source: {
            id: "probe",
            label: input.boardLabel?.trim() || jobSiteLabel(input.canonicalUrl),
            url: input.canonicalUrl,
          },
        });
        if (!inventory) {
          return {
            url: input.rawUrl,
            canonicalUrl: input.canonicalUrl,
            evidence: "feed",
            activeFeedVerified: false,
            feed: {
              url: null,
              statusCode: null,
              warning: "No public feed matched.",
            },
            reachable: false,
            statusCode: null,
            detectedProvider: atsProviderForUrl(input.canonicalUrl),
            ...jobSamples([], null),
            antiBotDetected: false,
            antiBotReason: null,
            error: "No public feed matched.",
          };
        }
        const jobs: SourceJob[] = [];
        for (const card of inventory.cards) {
          const company =
            card.providerFacts?.company ?? card.companyHint ?? null;
          const location =
            card.providerFacts?.location || card.locationHint || null;
          const cardUrl =
            JobSiteSchema.shape.url.safeParse(card.url).data ?? null;
          if (
            input.selection &&
            cardUrl &&
            input.selection.get(cardUrl) === null
          ) {
            const parsed = JobPostingSchema.safeParse({
              source: "target_site",
              sourceJobId: card.sourceJobId ?? cardUrl,
              canonicalUrl: cardUrl,
              applicationUrl: card.providerFacts?.applyUrl ?? cardUrl,
              title: card.title,
              company:
                company || input.boardLabel?.trim() || "Unknown employer",
              location: location || "Unknown",
              workMode: card.providerFacts?.workModes ?? [],
              applyPath: "unknown",
              easyApplyEligible: false,
              postedAt: card.providerFacts?.postedAt ?? card.postedAt ?? null,
              discoveredAt: new Date().toISOString(),
              salaryText: card.providerFacts?.salaryText ?? null,
              description: card.listingText ?? "",
              employmentType: card.providerFacts?.employmentType ?? null,
              atsProvider: inventory.provider ?? null,
            });
            if (parsed.success) input.selection.set(cardUrl, parsed.data);
            continue;
          }
          jobs.push({
            title: card.title,
            ...(card.listingText && card.listingText !== card.title
              ? { description: card.listingText }
              : {}),
            location,
            company,
            postedAt: card.providerFacts?.postedAt ?? card.postedAt ?? null,
            employmentType: card.providerFacts?.employmentType ?? null,
            url: cardUrl,
            ...(card.sourceJobId ? { sourceJobId: card.sourceJobId } : {}),
          });
        }
        const complete = inventory.complete && !inventory.cutShort;
        return {
          url: input.rawUrl,
          canonicalUrl: input.canonicalUrl,
          evidence: "feed",
          activeFeedVerified: Boolean(
            complete && inventory.listsOnlyActiveOpenings,
          ),
          feed: {
            url: endpoint,
            statusCode: 200,
            warning: complete
              ? null
              : inventory.notes.join(" ") ||
                "The provider returned an incomplete list.",
          },
          reachable: true,
          statusCode: 200,
          detectedProvider:
            inventory.provider ?? atsProviderForUrl(input.canonicalUrl),
          ...jobSamples(jobs, inventory.cards.length),
          antiBotDetected: false,
          antiBotReason: null,
          error: null,
        };
      } catch (error) {
        input.signal?.throwIfAborted();
        const message =
          error instanceof Error ? error.message : "Public feed probe failed.";
        const statusCode =
          error instanceof DiscoveryPageReadError ? error.status : null;
        return {
          url: input.rawUrl,
          canonicalUrl: input.canonicalUrl,
          evidence: "feed",
          activeFeedVerified: false,
          feed: { url: endpoint, statusCode, warning: message },
          reachable: false,
          statusCode,
          detectedProvider: atsProviderForUrl(input.canonicalUrl),
          ...jobSamples([], null),
          antiBotDetected: false,
          antiBotReason: null,
          error: message,
        };
      }
    };
    if (!input.read) return collectAdapterFeed();
    const result = await input.read("feed", endpoint, collectAdapterFeed);
    return { ...result, url: input.rawUrl, canonicalUrl: input.canonicalUrl };
  }
  const collectFeed = async (): Promise<ProbeEvidence> => {
    const collected = await collectPublicProviderJobs({
      target,
      artifact: { intelligence },
      source: "target_site",
      ...(input.signal ? { signal: input.signal } : {}),
      timeoutMs: input.timeoutMs,
      prepareForDiscovery: false,
    });

    const feed = {
      url: provider.publicApiUrlTemplate ?? null,
      statusCode: collected.httpStatus ?? null,
      warning: collected.warning,
    };
    // pagesCovered counts requests attempted, including failed fetches.
    const failed = collected.warning !== null && collected.jobs.length === 0;
    const jobs: SourceJob[] = [];
    for (const job of collected.jobs) {
      if (input.selection) {
        if (input.selection.get(job.canonicalUrl) === null)
          input.selection.set(job.canonicalUrl, job);
        continue;
      }
      jobs.push({
        title: job.title,
        ...(job.description && job.description !== job.title
          ? { description: job.description }
          : {}),
        location: job.location === "Unknown" ? null : job.location,
        company: job.company,
        postedAt: job.postedAt,
        department: job.department,
        employmentType: job.employmentType,
        // Never infer a posting address from a feed or board URL.
        url: JobSiteSchema.shape.url.safeParse(job.canonicalUrl).data ?? null,
      });
    }
    return {
      url: input.rawUrl,
      canonicalUrl: input.canonicalUrl,
      evidence: "feed",
      activeFeedVerified:
        !failed && listsOnlyActiveOpeningsForUrl(input.canonicalUrl),
      feed,
      reachable: !failed,
      statusCode: feed.statusCode,
      detectedProvider: provider.key,
      ...jobSamples(jobs, failed ? null : collected.jobs.length),
      antiBotDetected: false,
      antiBotReason: null,
      error: failed ? collected.warning : null,
    };
  };

  // A single-posting target changes the provider reader's ordering and URLs.
  // Board aliases and filters can otherwise point at exactly the same feed.
  const feedUrl = provider.publicApiUrlTemplate;
  if (!input.read || !feedUrl) return collectFeed();
  const key = hasStructuredAtsPostingAdapter(input.canonicalUrl)
    ? input.canonicalUrl
    : feedUrl;
  const result = await input.read("feed", key, collectFeed);
  return { ...result, url: input.rawUrl, canonicalUrl: input.canonicalUrl };
}

async function probeOneJobSource(input: ProbeInput): Promise<ProbeEvidence> {
  const canonical = canonicalJobSiteUrl(input.rawUrl);
  if (!canonical) {
    return {
      url: input.rawUrl,
      canonicalUrl: null,
      evidence: null,
      sampleJobs: [],
      reachable: false,
      statusCode: null,
      detectedProvider: null,
      sampleJobCount: null,
      sampleTitles: [],
      sampleLocations: [],
      antiBotDetected: false,
      antiBotReason: null,
      error: "Invalid public http or https URL.",
    };
  }

  if (input.probeUrl) {
    const load = () =>
      input.probeUrl!({
        rawUrl: input.rawUrl,
        canonicalUrl: canonical,
        signal: input.signal,
      });
    const result = input.read
      ? await input.read("probe", canonical, load)
      : await load();
    return { ...result, url: input.rawUrl };
  }

  const directAts = await probePublicAtsFeed({
    ...input,
    canonicalUrl: canonical,
  });
  if (directAts?.reachable) return directAts;
  // A failed provider API is separate from the careers page itself.
  if (input.read && !directAts) {
    const page = await input.read("page", canonical, () =>
      probePage(input, canonical),
    );
    return { ...page, url: input.rawUrl };
  }
  return probePage(input, canonical, directAts?.feed);
}

async function probePage(
  input: ProbeInput,
  canonical: string,
  feed?: ProbeEvidence["feed"],
): Promise<ProbeEvidence> {
  const initialProvider = detectProviderKeyForUrl(canonical);
  const timeout = createConnectionIdleTimeout(input.timeoutMs);
  const composed = composeAbortSignals(timeout.signal, input.signal);
  try {
    const response = await fetch(canonical, {
      method: "GET",
      redirect: "follow",
      signal: composed.signal,
      headers: {
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": PROBE_USER_AGENT,
      },
    });
    timeout.progress();

    const finalCanonical =
      (response.url ? canonicalJobSiteUrl(response.url) : null) ?? canonical;
    const body = await readPageText(response, timeout.progress);
    if (
      siteComparisonKey(finalCanonical) !== siteComparisonKey(canonical) &&
      response.ok
    ) {
      const redirectedTarget = buildProbeTarget(finalCanonical);
      const redirectedIntelligence = inferSourceIntelligenceFromTarget({
        target: redirectedTarget,
        currentArtifact: null,
      });
      if (
        redirectedIntelligence.provider?.apiAvailability === "available" ||
        listsOnlyActiveOpeningsForUrl(finalCanonical)
      ) {
        const redirectedAts = await probePublicAtsFeed({
          ...input,
          canonicalUrl: finalCanonical,
        });
        if (redirectedAts?.reachable) return redirectedAts;
        feed = redirectedAts?.feed ?? feed;
      }
    }

    const antiBot = detectAntiBotResponse(
      response.status,
      response.headers,
      body,
    );
    const finalProvider =
      detectProviderKeyForUrl(finalCanonical) ?? initialProvider;
    const samples = response.ok
      ? await pageEvidence(body, finalCanonical)
      : jobSamples([], null);

    return {
      url: input.rawUrl,
      canonicalUrl: finalCanonical,
      evidence: "page",
      ...(feed ? { feed } : {}),
      htmlTruncated: false,
      reachable: response.ok,
      statusCode: response.status,
      detectedProvider: finalProvider,
      ...samples,
      antiBotDetected: antiBot.detected,
      antiBotReason: antiBot.reason,
      error: response.ok
        ? null
        : antiBot.detected
          ? `HTTP ${response.status} (anti-bot challenge detected: ${antiBot.reason})`
          : `HTTP ${response.status}`,
    };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    const message = timeout.signal.aborted
      ? "Timed out waiting for a response."
      : error instanceof Error && error.message
        ? error.message.slice(0, 300)
        : "Network request failed.";
    return {
      url: input.rawUrl,
      canonicalUrl: canonical,
      evidence: "page",
      ...(feed ? { feed } : {}),
      sampleJobs: [],
      reachable: false,
      statusCode: null,
      detectedProvider: initialProvider,
      sampleJobCount: null,
      sampleTitles: [],
      sampleLocations: [],
      antiBotDetected: false,
      antiBotReason: null,
      error: message,
    };
  } finally {
    composed.cleanup();
    timeout.cleanup();
  }
}

/** Keep visible inventory separate from counts of published records. */
export function sourceOpeningRows(probe: ProbeEvidence): SourceJob[] {
  const rows = [...probe.sampleJobs];
  for (const link of probe.pageLinks ?? []) {
    if (link.kind !== "inventory_card" && link.providerTarget !== "posting")
      continue;
    rows.push({
      unverified: true,
      title: link.label || link.url,
      url: link.url,
      location: link.locationHint ?? null,
      company: link.companyHint ?? null,
      postedAt: link.postedAt ?? null,
      ...(link.sourceJobId ? { sourceJobId: link.sourceJobId } : {}),
      ...(link.listingText ? { description: link.listingText } : {}),
      ...(link.context ? { pageContext: link.context } : {}),
    });
  }
  return rows;
}

type Opening = JobPosting & {
  listingLocation?: string;
  listingCardText?: string;
};

function publishedPosting(row: SourceJob, url: string): JobPosting {
  // Use only this row. Nearby requisitions can have identical titles.
  const record = publishedRecords.get(row);
  const detail =
    record &&
    extractListingDetailFromHtml({
      html: `<script type="application/ld+json">${JSON.stringify(record)}</script>`,
      url,
    });
  const posted = Date.parse(row.postedAt ?? "");
  return JobPostingSchema.parse({
    source: "target_site",
    sourceJobId: row.sourceJobId?.trim() || url,
    collectionMethod: "careers_page",
    canonicalUrl: url,
    title: row.title,
    company: detail?.company || row.company?.trim() || "Company not stated",
    location: row.location || detail?.location || "Unknown",
    workMode: detail?.workModeHints ?? [],
    applyPath: "unknown",
    applicationUrl: record?.directApply === true ? url : null,
    easyApplyEligible: false,
    postedAt: Number.isFinite(posted) ? new Date(posted).toISOString() : null,
    discoveredAt: new Date().toISOString(),
    salaryText: detail?.salaryText ?? null,
    employmentType: detail?.employmentType ?? null,
    description: detail?.description ?? row.description ?? "",
  });
}

function hasBody(job: JobPosting) {
  return !!job.description.trim() && job.description.trim() !== job.title;
}

async function readOpeningDetail(
  reader: ListingSearchReader,
  board: string,
  job: JobPosting,
  evidence: string[],
  linkOnly: boolean,
): Promise<JobPosting | null> {
  const url = job.canonicalUrl;
  const probe = await probeStructuredAtsPosting(reader, url);
  if (probe.status === "unavailable") return null;
  if (probe.status === "found") {
    const ats = probe.posting;
    if (ats.providerClosed) return null;
    evidence.push(
      `Provider locations: ${JSON.stringify(ats.locationDetails)}`,
      `Provider metadata: ${JSON.stringify(ats.metadata)}`,
    );
    return JobPostingSchema.parse({
      ...job,
      sourceJobId: ats.sourceJobId || job.sourceJobId,
      canonicalUrl: ats.canonicalUrl,
      applicationUrl: ats.applicationUrl ?? job.applicationUrl,
      title: ats.title,
      company: ats.company || job.company,
      location: ats.location || job.location,
      workMode: ats.workModes.length ? ats.workModes : job.workMode,
      description: ats.description,
      salaryText: ats.salaryText ?? job.salaryText,
      employmentType: ats.employmentType ?? job.employmentType,
      department: ats.department ?? job.department,
      team: ats.team ?? job.team,
      postedAt: ats.postedAt ?? job.postedAt,
      atsProvider: ats.provider,
    });
  }
  const { html, finalUrl } = await reader.readPage(url, {
    signal: reader.signal,
  });
  const landed = normalizeJobIdentityUrl(finalUrl);
  if (landed === normalizeJobIdentityUrl(board) && url !== board) return null;
  const { sampleJobs } = extractJsonLdJobSamples(html, finalUrl);
  const row =
    sampleJobs.find((item) => item.url === finalUrl) ??
    sampleJobs.find((item) => item.url === url) ??
    sampleJobs.find(
      (item) => item.url && normalizeJobIdentityUrl(item.url) === landed,
    ) ??
    (sampleJobs.length === 1 && !sampleJobs[0]?.url
      ? sampleJobs[0]
      : undefined);
  // A link in Assistant research can lead to a real posting, but the text
  // of an ordinary destination alone is not a published vacancy.
  if (linkOnly && !row) return null;
  if (sampleJobs.length && !row)
    throw new Error(
      "The page returned other postings instead of this opening.",
    );
  const detail = row && publishedPosting(row, finalUrl);
  const visible = htmlToPlainText(html, { stripPageChrome: true });
  const published = detail && hasBody(detail) ? detail.description : null;
  if (!published && sampleJobs.length > 1)
    throw new Error(
      "The page showed several postings without a description for this opening.",
    );
  if (!published && detectAntiBotResponse(200, new Headers(), html).detected)
    throw new Error("The listing showed a verification challenge.");
  if (row?.workFacts)
    evidence.push(`Detail JobPosting: ${JSON.stringify(row.workFacts)}`);
  if (published && visible && visible !== published)
    evidence.push(`Visible listing page: ${visible}`);
  return {
    ...job,
    canonicalUrl: finalUrl,
    sourceJobId: row?.sourceJobId || job.sourceJobId,
    title: detail?.title ?? job.title,
    company:
      detail && detail.company !== "Company not stated"
        ? detail.company
        : job.company,
    location:
      detail && detail.location !== "Unknown" ? detail.location : job.location,
    workMode: detail?.workMode.length ? detail.workMode : job.workMode,
    salaryText: detail?.salaryText ?? job.salaryText,
    employmentType: detail?.employmentType ?? job.employmentType,
    postedAt: detail?.postedAt ?? job.postedAt,
    applicationUrl: detail?.applicationUrl ?? job.applicationUrl,
    description: published || visible,
  };
}

/** Resolve only explicitly selected, freshly observed URLs. Keep each failure
 * separate so a single inaccessible listing doesn't discard its neighbours. */
export async function readSourceOpenings(input: {
  url: string;
  openingUrls: readonly string[];
  boardLabel?: string | null | undefined;
  signal?: AbortSignal;
}) {
  const selection = new Map<string, Opening | null>(
    input.openingUrls.map((url) => [url, null]),
  );
  const failures = new Map<string, string>();
  if (!selection.size) return { selection, failures };
  const probe = await probeOneJobSource({
    rawUrl: input.url,
    boardLabel: input.boardLabel,
    signal: input.signal,
    timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
    selection,
  });
  input.signal?.throwIfAborted();
  if (!probe.reachable) {
    for (const url of selection.keys())
      failures.set(url, probe.error ?? "Could not read the job site.");
    return { selection, failures };
  }
  const rows = new Map<string, SourceJob>();
  for (const row of sourceOpeningRows(probe)) {
    if (!row.url || !selection.has(row.url)) continue;
    const prior = rows.get(row.url);
    if (!prior || (!prior.description && row.description))
      rows.set(row.url, row);
  }
  const links = new Map(
    probe.pageLinks
      ?.filter((link) => link.kind === "link")
      .map((link) => [link.url, link]),
  );
  let reader: ListingSearchReader | undefined;
  const ensureReader = async (): Promise<ListingSearchReader> => {
    if (!reader) {
      const { createHttpPageReader } = await import("@nestor/browser-runtime");
      reader = {
        readPage: createHttpPageReader(),
        ...(input.signal ? { signal: input.signal } : {}),
      };
    }
    return reader;
  };
  let boardEmployerName: string | null | undefined;
  const resolveFeedBoardEmployerName = async (
    feed: JobPosting,
  ): Promise<string | null> => {
    if (boardEmployerName !== undefined) return boardEmployerName;
    if (input.boardLabel?.trim()) {
      boardEmployerName = null;
      return null;
    }
    // Only look up board metadata when the feed fell back to capitalizing a
    // raw ATS slug (e.g. `triggerdev` -> `Triggerdev`).
    const slug = feed.providerIdentifier?.trim();
    const slugFallback = slug
      ? slug
          .replace(/[._-]+/gu, " ")
          .replace(/\bjobs?\b/giu, " ")
          .replace(/\s+/gu, " ")
          .trim()
          .replace(/\b\p{L}/gu, (character) => character.toLocaleUpperCase())
      : null;
    if (!slugFallback || feed.company !== slugFallback) {
      boardEmployerName = null;
      return null;
    }
    boardEmployerName = await readPublicBoardEmployerName(
      await ensureReader(),
      probe.canonicalUrl ?? input.url,
    ).catch(() => null);
    return boardEmployerName;
  };
  for (const [url, feed] of selection) {
    input.signal?.throwIfAborted();
    const row = rows.get(url);
    const link = links.get(url);
    if (!row && !feed && !link) {
      if (probe.antiBotDetected || probe.feed?.warning)
        failures.set(
          url,
          probe.feed?.warning ||
            "The site returned an incomplete list. Try checking again.",
        );
      continue;
    }
    selection.set(url, null);
    try {
      const card =
        feed ??
        publishedPosting(
          row ?? {
            url,
            title: link?.label || url,
            company: null,
            location: null,
          },
          url,
        );
      const context = row?.pageContext || link?.context;
      const evidence = [
        ...(context ? [context] : []),
        ...(row?.workFacts
          ? [`Inventory JobPosting: ${JSON.stringify(row.workFacts)}`]
          : []),
      ];
      let posting: JobPosting | null = card;
      if (!hasBody(card)) {
        posting = await readOpeningDetail(
          await ensureReader(),
          probe.canonicalUrl ?? input.url,
          card,
          evidence,
          !row && !feed,
        );
        if (!posting) continue;
        if (!hasBody(posting))
          throw new Error(
            "The listing did not return a description. Open it or retry.",
          );
      } else if (feed) {
        const displayCompany = await resolveFeedBoardEmployerName(feed);
        if (displayCompany) {
          posting = { ...posting, company: displayCompany };
        }
      }
      selection.set(url, {
        ...posting,
        ...(card.location !== "Unknown"
          ? { listingLocation: card.location }
          : {}),
        ...(evidence.length ? { listingCardText: evidence.join("\n\n") } : {}),
      });
    } catch (error) {
      input.signal?.throwIfAborted();
      if (
        error instanceof DiscoveryPageReadError &&
        [404, 410].includes(error.status)
      )
        continue;
      failures.set(
        url,
        error instanceof Error ? error.message : "Could not read the listing.",
      );
    }
  }
  input.signal?.throwIfAborted();
  return { selection, failures };
}

export interface ProbeJobSourcesInput {
  urls: readonly string[];
  existingSiteUrls: readonly string[];
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  concurrency?: number | undefined;
  turn?: AssistantTurnSession;
  refresh?: boolean | undefined;
  /** Optional offline/test fixture hook replacing live feed and HTML fetches. */
  probeUrl?: ProbeJobSourcesUrlHandler | undefined;
}

export async function probeJobSources(
  input: ProbeJobSourcesInput,
): Promise<JobSourceProbeResult[]> {
  const existing = new Map<string, string[]>();
  for (const url of input.existingSiteUrls) {
    for (const key of sourceKeys(url)) {
      const matches = existing.get(key) ?? [];
      matches.push(url);
      existing.set(key, matches);
    }
  }
  const read = input.turn
    ? researchReader(input.turn, input.refresh === true)
    : undefined;
  const timeoutMs = input.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const concurrency = Math.max(
    1,
    Math.min(
      input.concurrency ?? DEFAULT_PROBE_CONCURRENCY,
      input.urls.length || 1,
    ),
  );

  // Deduplicate in-flight probes by canonical URL while preserving exact input order.
  const results = new Array<JobSourceProbeResult>(input.urls.length);
  const inFlight = new Map<string, Promise<JobSourceProbeResult>>();
  let nextIndex = 0;

  const runWorker = async () => {
    for (;;) {
      input.signal?.throwIfAborted();
      const index = nextIndex;
      if (index >= input.urls.length) return;
      nextIndex += 1;
      const rawUrl = input.urls[index]!;
      const dedupeKey = canonicalJobSiteUrl(rawUrl);
      if (dedupeKey && inFlight.has(dedupeKey)) {
        const shared = await inFlight.get(dedupeKey)!;
        results[index] = { ...shared, url: rawUrl };
        continue;
      }
      const promise = probeOneJobSource({
        read,
        rawUrl,
        signal: input.signal,
        timeoutMs,
        probeUrl: input.probeUrl,
      }).then((result) => {
        const existingUrls = [
          ...new Set(
            [rawUrl, result.canonicalUrl]
              .flatMap((url) => (url ? sourceKeys(url) : []))
              .flatMap((key) => existing.get(key) ?? []),
          ),
        ];
        return {
          ...result,
          existingUrls,
          alreadyAdded: existingUrls.length > 0,
        };
      });
      if (dedupeKey) inFlight.set(dedupeKey, promise);
      results[index] = await promise;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return results;
}
