import { withTraceScope } from "@nestor/core/run-trace";
import type {
  FoundJob,
  ListingCard,
  ReadListingResult,
} from "@nestor/contracts";
import { getSourcePageChromeMap } from "../listing-page-chrome";
import { mapConcurrent } from "../model/ask-model";
import {
  type ReadListingsInput,
  type Read,
  readListingPage,
} from "./listing-page";
import { type PreparedRead, batchSource, prepareRead } from "./source-chrome";
import { toFoundJob } from "./found-job";
import { readBatch } from "./read-batch";

const READ_LISTINGS_WINDOW = 48;

/** Reads the full listings behind these cards, a window of them at a time. */
export async function readListings(
  input: ReadListingsInput,
): Promise<ReadListingResult> {
  if (input.cards.length > READ_LISTINGS_WINDOW) {
    const allJobs: FoundJob[] = [];
    const allFailures: ReadListingResult["failures"] = [];
    const allIndexes: NonNullable<ReadListingResult["indexes"]> = [];
    const allClosed: string[] = [];
    for (
      let offset = 0;
      offset < input.cards.length;
      offset += READ_LISTINGS_WINDOW
    ) {
      input.signal?.throwIfAborted();
      const windowResult = await readListings({
        ...input,
        cards: input.cards.slice(offset, offset + READ_LISTINGS_WINDOW),
      });
      allJobs.push(...windowResult.jobs);
      allFailures.push(...windowResult.failures);
      if (windowResult.indexes?.length)
        allIndexes.push(...windowResult.indexes);
      if (windowResult.closed?.length) allClosed.push(...windowResult.closed);
    }
    return {
      jobs: allJobs,
      failures: allFailures,
      ...(allIndexes.length ? { indexes: allIndexes } : {}),
      ...(allClosed.length ? { closed: allClosed } : {}),
    };
  }
  return readListingWindow(input);
}

async function readListingWindow(
  input: ReadListingsInput,
): Promise<ReadListingResult> {
  const failures: ReadListingResult["failures"] = [];
  const indexes: NonNullable<ReadListingResult["indexes"]> = [];
  const closed: string[] = [];
  // Every URL owns its read, even when another source printed the same card.
  const readOutcomes = await mapConcurrent(input.cards, 10, (card) =>
    withTraceScope(
      { sourceId: card.sourceId, sourceUrl: undefined, listingUrl: card.url },
      () => readListingPage(input, card),
    ),
  );
  const good: Read[] = [];
  for (const outcome of readOutcomes) {
    if (outcome.kind === "read") good.push(outcome.read);
    else if (outcome.kind === "failure") failures.push(outcome.failure);
    else closed.push(outcome.url);
  }
  const jobs: FoundJob[] = [];
  const chromeMap = getSourcePageChromeMap(input.signal ?? input.client);
  const uncertain: Read[] = [];
  for (const read of good) {
    if (read.card.providerFacts) {
      const job = toFoundJob(input, read, {
        title: read.card.title,
        ...read.card.providerFacts,
        workModes: [...read.card.providerFacts.workModes],
        sourceJobId: read.card.sourceJobId ?? null,
        seniority: null,
        closed: read.card.closed ?? false,
        fullListingRead: true,
      });
      if (job) jobs.push(job);
      continue;
    }
    // The model sees the landed page even when card hints or JSON-LD look
    // complete. Those facts cannot establish that the posting is still open.
    uncertain.push(read);
  }
  // Fetch failures, removed postings and provider-complete reads are final.
  const cardKey = (card: ListingCard) => `${card.sourceId}\n${card.url}`;
  const waiting = new Set(uncertain.map((read) => cardKey(read.card)));
  await input.onRead?.(
    input.cards.filter((card) => !waiting.has(cardKey(card))),
    {
      jobs: [...jobs],
      failures: [...failures],
      ...(closed.length ? { closed: [...closed] } : {}),
    },
  );
  const groupedBySource = new Map<string, PreparedRead[]>();
  for (const read of uncertain) {
    const item = prepareRead(input, read);
    const group = groupedBySource.get(item.sourceKey) ?? [];
    group.push(item);
    groupedBySource.set(item.sourceKey, group);
  }
  const groupedBatches = [...groupedBySource].flatMap(([sourceKey, group]) =>
    batchSource(input, chromeMap, sourceKey, group),
  );
  const batchParts = await mapConcurrent(groupedBatches, 6, (batch) =>
    readBatch(input, chromeMap, batch),
  );
  for (const part of batchParts) {
    jobs.push(...part.jobs);
    failures.push(...part.failures);
    indexes.push(...part.indexes);
  }
  return {
    jobs,
    failures,
    ...(indexes.length ? { indexes } : {}),
    ...(closed.length ? { closed } : {}),
  };
}
