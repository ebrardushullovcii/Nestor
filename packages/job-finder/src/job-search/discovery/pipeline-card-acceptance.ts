import type { FoundJob, ListingCard } from "@nestor/contracts";
import type {
  CardEvidenceState,
  PipelineInput,
  PipelineWaves,
} from "./pipeline-context";
import {
  cardEvidenceSnapshot,
  revisedListing,
} from "./pipeline-listing-evidence";
import { sourceSettings, type SourceWork } from "../run/source-work";

/** Quick gathers smaller screening waves; acceptance never waits on screening. */
const QUICK_REVIEW_INTERVAL = 100;
function deletePrefixedEntries(
  collection: Map<string, unknown> | Set<string>,
  prefix: string,
): void {
  for (const key of collection.keys()) {
    if (key.startsWith(prefix)) collection.delete(key);
  }
}

type EvidenceSnapshot = ReturnType<typeof cardEvidenceSnapshot>;
type CardQueue = {
  waves: Pick<PipelineWaves, "drop" | "push">;
  nested: Set<string>;
  restored: Map<string, Set<string>>;
};

export function createPipelineCardAcceptance(
  input: Pick<
    PipelineInput,
    "deps" | "settings" | "searchId" | "fits" | "write"
  >,
  queue: CardQueue,
  state: CardEvidenceState,
  save: (jobs: FoundJob[]) => void,
) {
  const { deps, settings } = input;
  const { waves, nested } = queue;
  const {
    lateClosedKeys,
    lateRejectedKeys,
    lateCardUpdates,
    savedInRunKeys,
    savedInRunIds,
    savedInRunAddedIds,
  } = state;
  const acceptedCardEvidence = new Map<
    string,
    Map<string, ReturnType<typeof cardEvidenceSnapshot>>
  >();

  const updateLateCard = createLateCardUpdater(input, state, save);
  const classifyChunk = createChunkClassifier(queue, updateLateCard);
  const accept = async (
    source: SourceWork,
    cards: readonly ListingCard[],
    fromDirectory = false,
  ) => {
    if (!cards.length) return;
    const id = source.target.id;
    let evidence = acceptedCardEvidence.get(id);
    if (!evidence) {
      evidence = new Map();
      acceptedCardEvidence.set(id, evidence);
    }
    const quick = sourceSettings(settings, source).depth === "quick";
    const chunk = quick ? QUICK_REVIEW_INTERVAL : 400;
    for (let offset = 0; offset < cards.length; offset += chunk) {
      const { fresh, updatedWaiting, newlyClosed } = classifyChunk(
        source,
        cards.slice(offset, offset + chunk),
        evidence,
        fromDirectory,
      );
      const closed = [...newlyClosed, ...fresh.filter((card) => card.closed)];
      if (closed.length)
        deps.store.closeFoundUrls(
          closed.map((card) => card.url),
          closed,
        );
      const activeOpenUrls = fresh
        .filter(
          (card) =>
            card.listsOnlyActiveOpenings === true &&
            !card.closed &&
            !card.searchRejection,
        )
        .map((card) => card.url);
      if (activeOpenUrls.length) {
        const { needsFitIds } = deps.store.restoreAgeHiddenUrls(activeOpenUrls);
        if (needsFitIds.length) input.fits.enqueue(needsFitIds);
      }
      if (fresh.length) {
        source.row.cards += fresh.length;
        input.write(source);
      }
      if (fresh.length || updatedWaiting.length) {
        await waves.push([...fresh, ...updatedWaiting]);
      }
      // Acceptance is durable. Screening is queue work, never a browser
      // tool's silent connection, in either search depth.
    }
  };

  return {
    accept,
    // Only a completed site clears its durable URLs. Partial sites need the
    // previous evidence when Keep reading revisits a saved or pending URL.
    releaseCardEvidence(
      source: SourceWork,
      rateLimitRequeueAttempts: Map<string, number>,
    ) {
      const id = source.target.id;
      const prefix = `${id}\n`;
      acceptedCardEvidence.delete(id);
      deletePrefixedEntries(lateCardUpdates, prefix);
      deletePrefixedEntries(lateClosedKeys, prefix);
      deletePrefixedEntries(lateRejectedKeys, prefix);
      deletePrefixedEntries(savedInRunKeys, prefix);
      deletePrefixedEntries(savedInRunIds, prefix);
      deletePrefixedEntries(savedInRunAddedIds, prefix);
      deletePrefixedEntries(nested, prefix);
      deletePrefixedEntries(rateLimitRequeueAttempts, prefix);
    },
  };
}

function keepObservationDate(
  incoming: ListingCard,
  prior: EvidenceSnapshot["evidence"] | undefined,
) {
  // Later checkpoints can supply just a body, a date or a label.
  // Keep the label with the clock from the same observation.
  return prior
    ? {
        ...incoming,
        ...(!incoming.postedAt &&
        !incoming.providerFacts?.postedAt &&
        prior.postedAt
          ? { postedAt: prior.postedAt }
          : {}),
        ...(!incoming.postedAtText &&
        prior.postedAtText &&
        prior.postedAtObservedAt
          ? {
              postedAtText: prior.postedAtText,
              postedAtObservedAt: prior.postedAtObservedAt,
            }
          : {}),
      }
    : incoming;
}

function updatedJob(
  card: ListingCard,
  pf: ListingCard["providerFacts"],
  existingJob: ReturnType<PipelineInput["deps"]["store"]["getJob"]> | null,
  revised: ReturnType<typeof revisedListing>,
): FoundJob {
  return {
    title: card.title,
    company: pf?.company ?? existingJob!.company,
    location: pf?.location ?? existingJob!.location,
    workModes: pf?.workModes ?? existingJob!.workModes,
    url: card.url,
    applyUrl: pf?.applyUrl ?? existingJob?.applyUrl ?? null,
    sourceId: card.sourceId,
    sourceLabel: card.sourceLabel,
    sourceJobId: card.sourceJobId ?? null,
    postedAt: existingJob?.postedAt ?? pf?.postedAt ?? card.postedAt ?? null,
    ...revised,
    ...savedJobFields(pf, existingJob),
  };
}

function createLateCardUpdater(
  input: Pick<PipelineInput, "deps" | "searchId">,
  state: CardEvidenceState,
  save: (jobs: FoundJob[]) => void,
) {
  const { deps } = input;
  const {
    lateClosedKeys,
    lateRejectedKeys,
    lateCardUpdates,
    savedInRunKeys,
    savedInRunIds,
    savedInRunAddedIds,
  } = state;
  const updateLateCard = (
    card: ListingCard,
    key: string,
    snapshots: {
      nextSnap: ReturnType<typeof cardEvidenceSnapshot>;
      prevSnap: ReturnType<typeof cardEvidenceSnapshot> | undefined;
    },
    changed: { becameEnriched: boolean; factsChanged: boolean },
  ) => {
    const { nextSnap, prevSnap } = snapshots;
    const { becameEnriched, factsChanged } = changed;
    if (nextSnap.closed) lateClosedKeys.add(key);
    else lateClosedKeys.delete(key);
    if (
      nextSnap.rejected &&
      !nextSnap.closed &&
      card.searchRejection?.category !== "preferences"
    ) {
      lateRejectedKeys.add(key);
      // If this run already persisted an unscored brand-new row to Found
      // before a hard late searchRejection arrived, move it out of Found.
      // Never auto-hide an open job once fit scoring has already scored
      // it (fit_score >= 0), and never auto-hide on soft preference or
      // posting-age rejections.
      const addedId = savedInRunAddedIds.get(key);
      if (addedId !== undefined) {
        const updated = deps.store
          .sql(
            "UPDATE jobs SET stage = 'hidden', hide_owner = 'person', stage_at = ?, stage_note = ? WHERE id = ? AND stage = 'found' AND fit_score < 0",
          )
          .run(
            Date.now(),
            card.searchRejection?.reason ??
              "Excluded by live listing verification.",
            addedId,
          );
        if (updated.changes) {
          deps.store.notify({
            cause: "stage",
            stages: ["found", "hidden"],
            ids: [addedId],
            searchId: input.searchId,
          });
        }
      }
    } else {
      lateRejectedKeys.delete(key);
    }
    if (
      (becameEnriched || factsChanged) &&
      !nextSnap.closed &&
      !nextSnap.rejected
    ) {
      lateCardUpdates.set(key, card);
      // Only update rows that already passed screening and were saved in
      // this run; never save a listing the screening model rejected.
      if (savedInRunKeys.has(key)) {
        const pf = card.providerFacts;
        const existingId = savedInRunIds.get(key);
        const existingJob =
          existingId !== undefined ? deps.store.getJob(existingId) : null;
        if (pf || existingJob) {
          const revised = revisedListing(
            deps,
            card,
            prevSnap?.evidence,
            existingJob,
          );
          save([updatedJob(card, pf, existingJob, revised)]);
        }
      }
    }
  };
  return updateLateCard;
}

function createChunkClassifier(
  queue: CardQueue,
  updateLateCard: ReturnType<typeof createLateCardUpdater>,
) {
  const { waves, nested, restored } = queue;
  const classifyChunk = (
    source: SourceWork,
    cards: readonly ListingCard[],
    evidence: Map<string, ReturnType<typeof cardEvidenceSnapshot>>,
    fromDirectory: boolean,
  ) => {
    const fresh: ListingCard[] = [];
    const updatedWaiting: ListingCard[] = [];
    const newlyClosed: ListingCard[] = [];
    for (const incoming of cards) {
      const prevSnap = evidence.get(incoming.url);
      const prior = prevSnap?.evidence;
      const card = keepObservationDate(incoming, prior);
      const key = `${source.target.id}\n${card.url}`;
      const firstNested = fromDirectory && !nested.has(key);
      if (firstNested) {
        nested.add(key);
        restored.get(source.target.id)?.delete(card.url);
      }
      const nextSnap = cardEvidenceSnapshot(card);
      if (!source.urls.has(card.url)) {
        source.urls.add(card.url);
        evidence.set(card.url, nextSnap);
        fresh.push(card);
        continue;
      }
      const becameClosed = nextSnap.closed && !prevSnap?.closed;
      const becameEnriched =
        nextSnap.enriched &&
        (!prevSnap?.enriched || nextSnap.textLen > prevSnap.textLen);
      const { factsChanged, rejectionChanged } = changedEvidence(
        nextSnap,
        prevSnap,
      );
      if (
        !firstNested &&
        !becameClosed &&
        !becameEnriched &&
        !factsChanged &&
        !rejectionChanged
      )
        continue;
      evidence.set(card.url, nextSnap);
      if (becameClosed) newlyClosed.push(card);
      // Replace waiting wave card if still queued so screening/reading sees
      // the latest live evidence without double-counting source.row.cards.
      const dropped = waves.drop(source.target.id, [card.url]);
      if (dropped.length > 0) {
        updatedWaiting.push(card);
      } else {
        updateLateCard(
          card,
          key,
          { nextSnap, prevSnap },
          { becameEnriched, factsChanged },
        );
      }
    }

    return { fresh, updatedWaiting, newlyClosed };
  };
  return classifyChunk;
}

function savedJobFields(
  pf: ListingCard["providerFacts"],
  existingJob: ReturnType<PipelineInput["deps"]["store"]["getJob"]> | null,
) {
  return {
    summary: existingJob?.summary ?? null,
    seniority: existingJob?.seniority ?? null,
    employmentType: pf?.employmentType ?? existingJob?.employmentType ?? null,
    salaryText: pf?.salaryText ?? existingJob?.salaryText ?? null,
    ...savedSalary(existingJob),
  };
}

function changedEvidence(
  nextSnap: EvidenceSnapshot,
  prevSnap: EvidenceSnapshot | undefined,
) {
  const factsChanged =
    prevSnap !== undefined &&
    (nextSnap.evidence.text !== prevSnap.evidence.text ||
      nextSnap.listingTextHash !== prevSnap.listingTextHash ||
      nextSnap.factsSigHash !== prevSnap.factsSigHash);
  const rejectionChanged =
    prevSnap !== undefined && nextSnap.rejected !== prevSnap.rejected;
  return { factsChanged, rejectionChanged };
}

function savedSalary(
  existingJob: ReturnType<PipelineInput["deps"]["store"]["getJob"]> | null,
) {
  return {
    salaryMin: existingJob?.salary?.min ?? null,
    salaryMax: existingJob?.salary?.max ?? null,
    salaryCurrency: existingJob?.salary?.currency ?? null,
  };
}
