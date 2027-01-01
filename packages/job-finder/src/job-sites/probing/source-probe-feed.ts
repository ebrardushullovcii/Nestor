import {
  jobSamples,
  type ProbeInput,
  type ProbeEvidence,
  type SourceJob,
} from "./source-probe-evidence";
import { buildProbeTarget } from "./source-probe-address";
import { createFetchFeedReader } from "./source-probe-http";
import {
  atsProviderForUrl,
  collectPublicFeed,
  hasStructuredAtsPostingAdapter,
  listsOnlyActiveOpeningsForUrl,
  publicBoardFeedUrl,
} from "@nestor/browser-agent/public-board-feed";
import {
  DiscoveryPageReadError,
  JobPostingSchema,
  JobSiteSchema,
  jobSiteLabel,
} from "@nestor/contracts";
import { inferSourceIntelligenceFromTarget } from "../instructions/workspace-source-intelligence";
import { collectPublicProviderJobs } from "../public-feeds/public-provider-collection";

export async function probePublicAtsFeed(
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
    const collectAdapterFeed = () => readAdapterFeed(input, endpoint);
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

async function readAdapterFeed(
  input: ProbeInput & { canonicalUrl: string },
  endpoint: string,
): Promise<ProbeEvidence> {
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
    const jobs = readAdapterFeedCards(inventory, input);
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
}

type AdapterInventory = NonNullable<
  Awaited<ReturnType<typeof collectPublicFeed>>
>;
function readAdapterFeedCards(
  inventory: AdapterInventory,
  input: ProbeInput,
): SourceJob[] {
  const jobs: SourceJob[] = [];
  for (const card of inventory.cards) {
    const company = card.providerFacts?.company ?? card.companyHint ?? null;
    const location = card.providerFacts?.location || card.locationHint || null;
    const cardUrl = JobSiteSchema.shape.url.safeParse(card.url).data ?? null;
    if (
      recordSelectedFeedCard({
        card,
        cardUrl,
        company,
        location,
        inventory,
        input,
      })
    )
      continue;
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

  return jobs;
}
function recordSelectedFeedCard({
  card,
  cardUrl,
  company,
  location,
  inventory,
  input,
}: {
  card: AdapterInventory["cards"][number];
  cardUrl: string | null;
  company: string | null;
  location: string | null;
  inventory: AdapterInventory;
  input: ProbeInput;
}): boolean {
  if (input.selection && cardUrl && input.selection.get(cardUrl) === null) {
    const parsed = parseSelectedFeedPosting({
      card,
      cardUrl,
      company,
      location,
      inventory,
      input,
    });
    if (parsed.success) input.selection.set(cardUrl, parsed.data);
    return true;
  }

  return false;
}

function parseSelectedFeedPosting({
  card,
  cardUrl,
  company,
  location,
  inventory,
  input,
}: Parameters<typeof recordSelectedFeedCard>[0] & { cardUrl: string }) {
  return JobPostingSchema.safeParse({
    source: "target_site",
    sourceJobId: card.sourceJobId ?? cardUrl,
    canonicalUrl: cardUrl,
    applicationUrl: card.providerFacts?.applyUrl ?? cardUrl,
    title: card.title,
    company: company || input.boardLabel?.trim() || "Unknown employer",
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
}
