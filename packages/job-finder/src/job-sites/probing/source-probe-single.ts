import {
  jobSamples,
  type ProbeInput,
  type ProbeEvidence,
} from "./source-probe-evidence";
import { probePublicAtsFeed } from "./source-probe-feed";
import {
  detectProviderKeyForUrl,
  buildProbeTarget,
} from "./source-probe-address";
import {
  composeAbortSignals,
  PROBE_USER_AGENT,
  readPageText,
  detectAntiBotResponse,
} from "./source-probe-http";
import { pageEvidence } from "./source-probe-page-evidence";
import { listsOnlyActiveOpeningsForUrl } from "@nestor/browser-agent/public-board-feed";
import { createConnectionIdleTimeout } from "@nestor/core";
import { canonicalJobSiteUrl, siteComparisonKey } from "@nestor/contracts";
import { inferSourceIntelligenceFromTarget } from "../instructions/workspace-source-intelligence";

export async function probeOneJobSource(
  input: ProbeInput,
): Promise<ProbeEvidence> {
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
    if (isSuccessfulRedirect(response, canonical, finalCanonical)) {
      if (hasRedirectedFeed(finalCanonical)) {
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
    const message = sourceProbeError(error, timeout.signal);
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

function isSuccessfulRedirect(
  response: Response,
  canonical: string,
  finalCanonical: string,
) {
  return (
    siteComparisonKey(finalCanonical) !== siteComparisonKey(canonical) &&
    response.ok
  );
}
function hasRedirectedFeed(finalCanonical: string) {
  const redirectedTarget = buildProbeTarget(finalCanonical);
  const redirectedIntelligence = inferSourceIntelligenceFromTarget({
    target: redirectedTarget,
    currentArtifact: null,
  });

  return (
    redirectedIntelligence.provider?.apiAvailability === "available" ||
    listsOnlyActiveOpeningsForUrl(finalCanonical)
  );
}

function sourceProbeError(error: unknown, timeout: AbortSignal) {
  return timeout.aborted
    ? "Timed out waiting for a response."
    : error instanceof Error && error.message
      ? error.message.slice(0, 300)
      : "Network request failed.";
}
