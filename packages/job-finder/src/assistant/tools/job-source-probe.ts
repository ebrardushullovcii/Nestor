import { createConnectionIdleTimeout } from "@nestor/core";
import {
  canonicalJobSiteUrl,
  jobSiteLabel,
  siteComparisonKey,
  type JobDiscoveryTarget,
} from "@nestor/contracts";
import {
  collectPublicProviderJobs,
  inferSourceIntelligenceFromTarget,
} from "../../internal/workspace-source-intelligence";

export interface JobSourceProbeResult {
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
  alreadyAdded: boolean;
  error: string | null;
}

export interface ProbedSourceFacts {
  canonicalUrl: string;
  detectedProvider: string | null;
  sampleJobCount: number | null;
}

const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
const DEFAULT_PROBE_CONCURRENCY = 6;
const MAX_HTML_PROBE_BYTES = 256 * 1024;
const MAX_SAMPLE_ITEMS = 8;
const MAX_CACHED_CONVERSATIONS = 50;
const MAX_CACHED_URLS_PER_CONVERSATION = 200;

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

const probeCacheByConversation = new Map<
  string,
  Map<string, ProbedSourceFacts>
>();

export function rememberProbedJobSources(
  conversationId: string,
  results: readonly JobSourceProbeResult[],
): void {
  if (!conversationId) return;
  let bucket = probeCacheByConversation.get(conversationId);
  if (bucket) {
    // Refresh conversation recency for LRU eviction.
    probeCacheByConversation.delete(conversationId);
    probeCacheByConversation.set(conversationId, bucket);
  } else {
    if (probeCacheByConversation.size >= MAX_CACHED_CONVERSATIONS) {
      const oldestKey = probeCacheByConversation.keys().next().value;
      if (oldestKey !== undefined) probeCacheByConversation.delete(oldestKey);
    }
    bucket = new Map();
    probeCacheByConversation.set(conversationId, bucket);
  }
  for (const item of results) {
    if (!item.canonicalUrl) continue;
    const facts: ProbedSourceFacts = {
      canonicalUrl: item.canonicalUrl,
      detectedProvider: item.detectedProvider,
      sampleJobCount: item.sampleJobCount,
    };
    const keys = new Set([
      siteComparisonKey(item.canonicalUrl),
      siteComparisonKey(item.url),
    ]);
    for (const key of keys) {
      bucket.delete(key);
      bucket.set(key, facts);
      if (bucket.size > MAX_CACHED_URLS_PER_CONVERSATION) {
        const oldest = bucket.keys().next().value;
        if (oldest !== undefined) bucket.delete(oldest);
      }
    }
  }
}

export function lookupProbedJobSource(
  conversationId: string,
  url: string,
): ProbedSourceFacts | null {
  const bucket = probeCacheByConversation.get(conversationId);
  if (!bucket) return null;
  return bucket.get(siteComparisonKey(url)) ?? null;
}

function buildProbeTarget(canonicalUrl: string): JobDiscoveryTarget {
  return {
    id: "probe_candidate",
    label: jobSiteLabel(canonicalUrl),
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
  return intelligence.provider?.key ?? null;
}

/**
 * Source-generic provider + board identifier key (e.g. `greenhouse:acme`)
 * derived from existing capability rules so host aliases for the same board
 * deduplicate cleanly.
 */
export function providerBoardKeyForUrl(url: string): string | null {
  const canonical = canonicalJobSiteUrl(url);
  if (!canonical) return null;
  const intelligence = inferSourceIntelligenceFromTarget({
    target: buildProbeTarget(canonical),
    currentArtifact: null,
  });
  const provider = intelligence.provider;
  if (!provider || provider.key === "other") return null;
  const identifier = (
    provider.boardToken ??
    provider.boardSlug ??
    provider.providerIdentifier
  )
    ?.trim()
    .toLowerCase();
  if (!identifier) return null;
  return `${provider.key.toLowerCase()}:${identifier}`;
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

function uniqueLimited(
  values: readonly (string | null | undefined)[],
  limit: number,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const cleaned = raw?.replace(/\s+/gu, " ").trim() ?? "";
    if (!cleaned || cleaned.toLowerCase() === "unknown") continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= limit) break;
  }
  return out;
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
  onProgress: () => void,
): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    onProgress();
    return text.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let bytesRead = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      onProgress();
      if (chunk.done) break;
      const value = chunk.value;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - bytesRead;
      if (value.byteLength >= remaining) {
        text += decoder.decode(value.subarray(0, remaining), { stream: false });
        await reader.cancel().catch(() => undefined);
        return text;
      }
      bytesRead += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

export function detectAntiBotResponse(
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
  if (/telecommute/iu.test(locationType)) {
    const applicantLoc = asRecord(node.applicantLocationRequirements);
    const region =
      typeof applicantLoc?.name === "string" && applicantLoc.name.trim()
        ? `Remote (${applicantLoc.name.trim()})`
        : "Remote";
    if (!parts.some((part) => /\bremote\b/iu.test(part))) {
      parts.unshift(region);
    }
  }
  return parts.length > 0 ? parts.join("; ") : null;
}

function collectJsonLdJobPostings(
  value: unknown,
  out: { title: string; location: string | null }[],
  depth = 0,
): void {
  if (depth > 6 || !value) return;
  if (Array.isArray(value)) {
    for (const entry of value) collectJsonLdJobPostings(entry, out, depth + 1);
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
      out.push({ title, location: formatJsonLdLocation(node) });
    }
  }
  if (node["@graph"]) {
    collectJsonLdJobPostings(node["@graph"], out, depth + 1);
  }
  if (node.itemListElement) {
    collectJsonLdJobPostings(node.itemListElement, out, depth + 1);
  }
}

/** Extracts factual schema.org JobPosting items from HTML JSON-LD blocks when present. */
export function extractJsonLdJobSamples(html: string): {
  sampleJobCount: number | null;
  sampleTitles: string[];
  sampleLocations: string[];
} {
  const postings: { title: string; location: string | null }[] = [];
  const scriptPattern =
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/giu;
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
  if (postings.length === 0) {
    return { sampleJobCount: null, sampleTitles: [], sampleLocations: [] };
  }
  return {
    sampleJobCount: postings.length,
    sampleTitles: uniqueLimited(
      postings.map((item) => item.title),
      MAX_SAMPLE_ITEMS,
    ),
    sampleLocations: uniqueLimited(
      postings.map((item) => item.location),
      MAX_SAMPLE_ITEMS,
    ),
  };
}

function isAlreadyAddedUrl(
  existingKeys: ReadonlySet<string>,
  existingBoardKeys: ReadonlySet<string>,
  ...urls: readonly string[]
): boolean {
  for (const url of urls) {
    if (existingKeys.has(siteComparisonKey(url))) return true;
    const boardKey = providerBoardKeyForUrl(url);
    if (boardKey && existingBoardKeys.has(boardKey)) return true;
  }
  return false;
}

async function probePublicAtsFeed(input: {
  rawUrl: string;
  canonicalUrl: string;
  existingKeys: ReadonlySet<string>;
  existingBoardKeys: ReadonlySet<string>;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
}): Promise<JobSourceProbeResult | null> {
  const target = buildProbeTarget(input.canonicalUrl);
  const intelligence = inferSourceIntelligenceFromTarget({
    target,
    currentArtifact: null,
  });
  const provider = intelligence.provider;
  if (!provider || provider.apiAvailability !== "available") {
    return null;
  }
  const alreadyAdded = isAlreadyAddedUrl(
    input.existingKeys,
    input.existingBoardKeys,
    input.canonicalUrl,
    input.rawUrl,
  );
  const collected = await collectPublicProviderJobs({
    target,
    artifact: { intelligence },
    source: "target_site",
    ...(input.signal ? { signal: input.signal } : {}),
    timeoutMs: input.timeoutMs,
    prepareForDiscovery: false,
  });

  if (typeof collected.httpStatus === "number") {
    return {
      url: input.rawUrl,
      canonicalUrl: input.canonicalUrl,
      reachable: false,
      statusCode: collected.httpStatus,
      detectedProvider: provider.key,
      sampleJobCount: null,
      sampleTitles: [],
      sampleLocations: [],
      antiBotDetected: false,
      antiBotReason: null,
      alreadyAdded,
      error: collected.warning ?? `HTTP ${collected.httpStatus}`,
    };
  }

  if (
    collected.warning &&
    collected.jobs.length === 0 &&
    (collected.pagesCovered ?? 0) === 0
  ) {
    return {
      url: input.rawUrl,
      canonicalUrl: input.canonicalUrl,
      reachable: false,
      statusCode: null,
      detectedProvider: provider.key,
      sampleJobCount: null,
      sampleTitles: [],
      sampleLocations: [],
      antiBotDetected: false,
      antiBotReason: null,
      alreadyAdded,
      error: collected.warning,
    };
  }

  return {
    url: input.rawUrl,
    canonicalUrl: input.canonicalUrl,
    reachable: true,
    statusCode: 200,
    detectedProvider: provider.key,
    sampleJobCount: collected.jobs.length,
    sampleTitles: uniqueLimited(
      collected.jobs.map((job) => job.title),
      MAX_SAMPLE_ITEMS,
    ),
    sampleLocations: uniqueLimited(
      collected.jobs.map((job) => job.location),
      MAX_SAMPLE_ITEMS,
    ),
    antiBotDetected: false,
    antiBotReason: null,
    alreadyAdded,
    error: null,
  };
}

async function probeOneJobSource(input: {
  rawUrl: string;
  existingKeys: ReadonlySet<string>;
  existingBoardKeys: ReadonlySet<string>;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
}): Promise<JobSourceProbeResult> {
  const canonical = canonicalJobSiteUrl(input.rawUrl);
  if (!canonical) {
    return {
      url: input.rawUrl,
      canonicalUrl: null,
      reachable: false,
      statusCode: null,
      detectedProvider: null,
      sampleJobCount: null,
      sampleTitles: [],
      sampleLocations: [],
      antiBotDetected: false,
      antiBotReason: null,
      alreadyAdded: false,
      error: "Invalid public http or https URL.",
    };
  }

  const directAts = await probePublicAtsFeed({
    rawUrl: input.rawUrl,
    canonicalUrl: canonical,
    existingKeys: input.existingKeys,
    existingBoardKeys: input.existingBoardKeys,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
  });
  if (directAts) return directAts;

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
    if (
      siteComparisonKey(finalCanonical) !== siteComparisonKey(canonical) &&
      response.ok
    ) {
      const redirectedTarget = buildProbeTarget(finalCanonical);
      const redirectedIntelligence = inferSourceIntelligenceFromTarget({
        target: redirectedTarget,
        currentArtifact: null,
      });
      if (redirectedIntelligence.provider?.apiAvailability === "available") {
        await response.body?.cancel().catch(() => undefined);
        const redirectedAts = await probePublicAtsFeed({
          rawUrl: input.rawUrl,
          canonicalUrl: finalCanonical,
          existingKeys: input.existingKeys,
          existingBoardKeys: input.existingBoardKeys,
          signal: input.signal,
          timeoutMs: input.timeoutMs,
        });
        if (redirectedAts) return redirectedAts;
      }
    }

    const body = await readBoundedText(
      response,
      MAX_HTML_PROBE_BYTES,
      timeout.progress,
    );
    const antiBot = detectAntiBotResponse(
      response.status,
      response.headers,
      body,
    );
    const finalProvider =
      detectProviderKeyForUrl(finalCanonical) ?? initialProvider;
    const alreadyAdded = isAlreadyAddedUrl(
      input.existingKeys,
      input.existingBoardKeys,
      finalCanonical,
      canonical,
    );
    const samples =
      response.ok && !antiBot.detected
        ? extractJsonLdJobSamples(body)
        : { sampleJobCount: null, sampleTitles: [], sampleLocations: [] };

    return {
      url: input.rawUrl,
      canonicalUrl: finalCanonical,
      reachable: response.ok,
      statusCode: response.status,
      detectedProvider: finalProvider,
      sampleJobCount: samples.sampleJobCount,
      sampleTitles: samples.sampleTitles,
      sampleLocations: samples.sampleLocations,
      antiBotDetected: antiBot.detected,
      antiBotReason: antiBot.reason,
      alreadyAdded,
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
      reachable: false,
      statusCode: null,
      detectedProvider: initialProvider,
      sampleJobCount: null,
      sampleTitles: [],
      sampleLocations: [],
      antiBotDetected: false,
      antiBotReason: null,
      alreadyAdded: isAlreadyAddedUrl(
        input.existingKeys,
        input.existingBoardKeys,
        canonical,
      ),
      error: message,
    };
  } finally {
    composed.cleanup();
    timeout.cleanup();
  }
}

export async function probeJobSources(input: {
  urls: readonly string[];
  existingSiteUrls: readonly string[];
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  concurrency?: number | undefined;
}): Promise<JobSourceProbeResult[]> {
  const existingKeys = new Set(input.existingSiteUrls.map(siteComparisonKey));
  const existingBoardKeys = new Set<string>();
  for (const existingUrl of input.existingSiteUrls) {
    const boardKey = providerBoardKeyForUrl(existingUrl);
    if (boardKey) existingBoardKeys.add(boardKey);
  }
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
      const canonical = canonicalJobSiteUrl(rawUrl);
      const dedupeKey = canonical ? siteComparisonKey(canonical) : null;
      if (dedupeKey && inFlight.has(dedupeKey)) {
        const shared = await inFlight.get(dedupeKey)!;
        results[index] = { ...shared, url: rawUrl };
        continue;
      }
      const promise = probeOneJobSource({
        rawUrl,
        existingKeys,
        existingBoardKeys,
        signal: input.signal,
        timeoutMs,
      });
      if (dedupeKey) inFlight.set(dedupeKey, promise);
      results[index] = await promise;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return results;
}
