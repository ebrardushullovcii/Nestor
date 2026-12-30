import type {
  FoundJob,
  ListingCard,
  ReadListingResult,
} from "@nestor/contracts";
import type {
  CardEvidenceState,
  NoteMissingSource,
  PipelineInput,
  PipelineStore,
} from "./pipeline-context";
import { revisedListing } from "./pipeline-listing-evidence";

export function createFinishRead(
  input: Pick<
    PipelineInput,
    "deps" | "sources" | "searchId" | "needsAccess" | "write" | "settled"
  >,
  durable: PipelineStore,
  evidence: ReadEvidence,
  effects: {
    save: (jobs: FoundJob[]) => void;
    noteMissingSource: NoteMissingSource;
  },
) {
  const { deps, sources } = input;
  const { save, noteMissingSource } = effects;
  const reconcileRead = createReadReconciler(deps, evidence);
  const finishRead = (
    cards: readonly ListingCard[],
    result: ReadListingResult,
    acknowledge = true,
  ) =>
    deps.store.transaction(() => {
      const bySource = new Map<string, ListingCard[]>();
      for (const card of cards) {
        const group = bySource.get(card.sourceId) ?? [];
        group.push(card);
        bySource.set(card.sourceId, group);
      }

      const { currentJobs, details, closed } = reconcileRead(cards, result);
      if (currentJobs.length) save(currentJobs);
      const quality = (card: ListingCard) =>
        details.get(`${card.sourceId}\n${card.url}`);
      const failures = new Map(
        result.failures.map((failure) => [failure.url, failure]),
      );
      if (closed.size) deps.store.closeFoundUrls([...closed], cards);
      if (acknowledge)
        durable.acknowledgeCards(
          input.searchId,
          cards
            .filter(
              (card) =>
                sources.has(card.sourceId) &&
                (quality(card) === true ||
                  (!failures.has(card.url) && quality(card) !== false)),
            )
            .map((card) => ({
              card,
              outcome: closed.has(card.url)
                ? "related_removed"
                : quality(card) === true
                  ? "related_full"
                  : "related",
            })),
        );
      for (const [id, group] of bySource) {
        const source = sources.get(id);
        if (!source) {
          noteMissingSource("finish_read", id, group.length, { cards: group });
          continue;
        }
        source.processed += group.length;
        for (const card of group) {
          const full = quality(card);
          if (full === true)
            source.row.fullReads = (source.row.fullReads ?? 0) + 1;
          if (full === false)
            source.row.partialReads = (source.row.partialReads ?? 0) + 1;
          if (closed.has(card.url)) source.removed++;
          // A listing already read in full succeeded; do not double-count it
          // as a failed read or flip its source to needs_you.
          const failure = full === true ? undefined : failures.get(card.url);
          if (failure) {
            source.row.failedReads++;
            // A listing's failure says nothing about the rest of its source.
            source.readFailures.push(`${card.url}: ${failure.reason}`);
            if (failure.needsYou)
              input.needsAccess(
                source,
                `${source.target.label} (${card.url}): ${failure.reason}`,
                failure.blockedBy,
                failure.blockedBy === "security_check",
              );
          }
        }
        input.write(source);
        durable.put(input.searchId, source.row);
        input.settled(source);
      }
    });

  return finishRead;
}

type ReadEvidence = Pick<
  CardEvidenceState,
  "lateClosedKeys" | "lateRejectedKeys" | "lateCardUpdates" | "savedInRunKeys"
>;

function createReadReconciler(
  deps: Pick<PipelineInput["deps"], "store">,
  evidence: ReadEvidence,
) {
  const { lateClosedKeys, lateRejectedKeys, lateCardUpdates, savedInRunKeys } =
    evidence;
  const reconcileRead = (
    cards: readonly ListingCard[],
    result: ReadListingResult,
  ) => {
    const currentJobs: FoundJob[] = [];
    const details = new Map<string, boolean>();
    const closedCardKeys = new Set(
      cards
        .filter((card) => card.closed)
        .map((card) => `${card.sourceId}\n${card.url}`),
    );
    const closed = new Set(result.closed ?? []);
    const consumedLateUpdates = new Set<string>();
    for (const rawJob of result.jobs) {
      const urls = new Set([
        rawJob.url,
        ...(rawJob.listingCardEvidence ? [rawJob.listingCardEvidence.url] : []),
        ...(rawJob.alternateUrls ?? []),
      ]);
      const markedClosed = [...urls].some(
        (url) =>
          closedCardKeys.has(`${rawJob.sourceId}\n${url}`) ||
          closed.has(url) ||
          lateClosedKeys.has(`${rawJob.sourceId}\n${url}`),
      );
      if (
        !markedClosed &&
        [...urls].some((url) =>
          lateRejectedKeys.has(`${rawJob.sourceId}\n${url}`),
        )
      ) {
        continue;
      }
      if (markedClosed) closed.add(rawJob.url);
      const lateUpdate = [...urls]
        .map((url) => lateCardUpdates.get(`${rawJob.sourceId}\n${url}`))
        .find(Boolean);
      const enrichedRaw = applyLateUpdate(deps, rawJob, {
        lateUpdate,
        cards,
        urls,
        markedClosed,
      });
      const job: FoundJob =
        markedClosed && !enrichedRaw.hiddenReason?.startsWith("Closed:")
          ? {
              ...enrichedRaw,
              hiddenReason:
                "Closed: this vacancy is no longer accepting applications.",
            }
          : enrichedRaw;
      // Never auto-hide an open live job solely for posting age after reading;
      // preserve postedAt as a factual field for the fit model.
      currentJobs.push(job);
      for (const url of urls) {
        const key = `${job.sourceId}\n${url}`;
        if (lateCardUpdates.has(key)) consumedLateUpdates.add(key);
        if (!markedClosed) savedInRunKeys.add(key);
        recordReadQuality(job, key, details);
      }
    }
    for (const key of consumedLateUpdates) lateCardUpdates.delete(key);

    return { currentJobs, details, closed };
  };
  return reconcileRead;
}

function recordReadQuality(
  job: FoundJob,
  key: string,
  details: Map<string, boolean>,
) {
  if (job.facts?.fullListingRead === true) details.set(key, true);
  else if (
    job.facts?.fullListingRead === false &&
    !job.hiddenReason?.startsWith("Closed:") &&
    !details.has(key)
  )
    details.set(key, false);
}

function applyLateUpdate(
  deps: Pick<PipelineInput["deps"], "store">,
  rawJob: FoundJob,
  read: {
    lateUpdate: ListingCard | undefined;
    cards: readonly ListingCard[];
    urls: Set<string>;
    markedClosed: boolean;
  },
) {
  const { lateUpdate, cards, urls, markedClosed } = read;
  const latePostedAt = !markedClosed
    ? (lateUpdate?.providerFacts?.postedAt ?? lateUpdate?.postedAt ?? null)
    : null;
  // A provider body and its fields are one observation. A removed
  // restriction can make this version shorter than the in-flight read.
  const readCard =
    lateUpdate &&
    cards.find(
      (card) => card.sourceId === rawJob.sourceId && urls.has(card.url),
    );
  const revised =
    !markedClosed &&
    lateUpdate &&
    (lateUpdate.listingText ||
      lateUpdate.providerFacts ||
      lateUpdate.postedAtText !== readCard?.postedAtText ||
      lateUpdate.locationHint !== readCard?.locationHint ||
      lateUpdate.text !== readCard?.text)
      ? revisedListing(deps, lateUpdate, readCard, rawJob)
      : undefined;
  return mergeLateFacts(rawJob, lateUpdate, latePostedAt, revised);
}

function mergeLateFacts(
  rawJob: FoundJob,
  lateUpdate: ListingCard | undefined,
  latePostedAt: string | null,
  revised: ReturnType<typeof revisedListing> | undefined,
) {
  const enrichedRaw: FoundJob =
    revised || (latePostedAt && !rawJob.postedAt)
      ? {
          ...rawJob,
          ...(revised
            ? {
                ...revised,
                location:
                  lateUpdate?.providerFacts?.location ?? rawJob.location,
                workModes:
                  lateUpdate?.providerFacts?.workModes ?? rawJob.workModes,
                facts: { ...rawJob.facts, ...revised.facts },
              }
            : {}),
          ...(latePostedAt && !rawJob.postedAt
            ? { postedAt: latePostedAt }
            : {}),
        }
      : rawJob;
  return enrichedRaw;
}
