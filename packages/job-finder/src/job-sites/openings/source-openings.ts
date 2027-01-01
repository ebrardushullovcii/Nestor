import { type ProbeEvidence, type SourceJob } from "../probing/source-probe-evidence";
import { probeOneJobSource } from "../probing/source-probe-single";
import { DEFAULT_PROBE_TIMEOUT_MS } from "../probing/source-probe-http";
import {
  publishedPosting,
  hasBody,
  readOpeningDetail,
} from "./source-opening-detail";
import { readPublicBoardEmployerName } from "@nestor/browser-agent/public-board-feed";
import {
  DiscoveryPageReadError,
  type JobPosting,
  type ListingSearchReader,
} from "@nestor/contracts";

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
  const { rows, links } = indexOpeningRows(probe, selection);
  const { ensureReader, resolveFeedBoardEmployerName } = openingReader(
    input,
    probe,
  );
  for (const [url, feed] of selection) {
    input.signal?.throwIfAborted();
    const row = rows.get(url);
    const link = links.get(url);
    if (!row && !feed && !link) {
      noteMissingOpening(probe, failures, url);
      continue;
    }
    selection.set(url, null);
    try {
      const { card, evidence } = openingCard(url, { feed, row, link });
      let posting: JobPosting | null = card;
      if (!hasBody(card)) {
        posting = await readOpeningDetail(
          await ensureReader(),
          openingDetailInput({ probe, input, card, evidence, row, feed }),
        );
        if (!posting) continue;
        assertOpeningHasDescription(posting);
      } else if (feed) {
        const displayCompany = await resolveFeedBoardEmployerName(feed);
        posting = applyBoardEmployer(posting, displayCompany);
      }
      selection.set(url, selectedOpening(posting, card, evidence));
    } catch (error) {
      input.signal?.throwIfAborted();
      if (openingIsGone(error)) continue;
      failures.set(
        url,
        error instanceof Error ? error.message : "Could not read the listing.",
      );
    }
  }
  input.signal?.throwIfAborted();
  return { selection, failures };
}

function indexOpeningRows(
  probe: ProbeEvidence,
  selection: ReadonlyMap<string, Opening | null>,
) {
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

  return { rows, links };
}
function openingReader(
  input: {
    url: string;
    boardLabel?: string | null | undefined;
    signal?: AbortSignal;
  },
  probe: ProbeEvidence,
) {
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

  return { ensureReader, resolveFeedBoardEmployerName };
}
function openingCard(
  url: string,
  {
    feed,
    row,
    link,
  }: {
    feed: JobPosting | null;
    row: SourceJob | undefined;
    link: NonNullable<ProbeEvidence["pageLinks"]>[number] | undefined;
  },
) {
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

  return { card, evidence };
}
function selectedOpening(
  posting: JobPosting,
  card: JobPosting,
  evidence: string[],
): Opening {
  return {
    ...posting,
    ...(card.location !== "Unknown" ? { listingLocation: card.location } : {}),
    ...(evidence.length ? { listingCardText: evidence.join("\n\n") } : {}),
  };
}
function noteMissingOpening(
  probe: ProbeEvidence,
  failures: Map<string, string>,
  url: string,
) {
  if (probe.antiBotDetected || probe.feed?.warning)
    failures.set(
      url,
      probe.feed?.warning ||
        "The site returned an incomplete list. Try checking again.",
    );
}

function assertOpeningHasDescription(posting: JobPosting) {
  if (!hasBody(posting))
    throw new Error(
      "The listing did not return a description. Open it or retry.",
    );
}
function openingIsGone(error: unknown) {
  return (
    error instanceof DiscoveryPageReadError && [404, 410].includes(error.status)
  );
}
function openingDetailInput({
  probe,
  input,
  card,
  evidence,
  row,
  feed,
}: {
  probe: ProbeEvidence;
  input: { url: string };
  card: JobPosting;
  evidence: string[];
  row: SourceJob | undefined;
  feed: JobPosting | null;
}): Parameters<typeof readOpeningDetail>[1] {
  return {
    board: probe.canonicalUrl ?? input.url,
    job: card,
    evidence,
    linkOnly: !row && !feed,
  };
}
function applyBoardEmployer(
  posting: JobPosting,
  displayCompany: string | null,
): JobPosting {
  if (displayCompany) return { ...posting, company: displayCompany };
  return posting;
}
