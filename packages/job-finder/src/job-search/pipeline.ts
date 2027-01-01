import { createSearchSourcesStore } from "@nestor/db/job-store";
import { abortable, concurrency } from "./discovery/search-concurrency";
import { createCardWaves } from "./discovery/card-waves";
import type { PipelineInput } from "./discovery/pipeline-context";
import { type SourceWork } from "./run/source-work";

import { createPipelineCardAcceptance } from "./discovery/pipeline-card-acceptance";
import { createPipelineCollection } from "./inventory/pipeline-collection";
import { createPipelineDirectories } from "./inventory/pipeline-directories";
import { createCardEvidenceState } from "./discovery/pipeline-listing-evidence";
import { createPipelineListingReads } from "./discovery/pipeline-listing-reads";
import { createPipelineReadQueue } from "./discovery/pipeline-read-queue";
import { createPipelineReadRequeue } from "./discovery/pipeline-read-requeue";
import { createFinishRead } from "./discovery/pipeline-read-results";
import { createPipelineSave } from "./discovery/pipeline-save";
import { createPipelineScreening } from "./discovery/pipeline-screening";
import {
  createKnownSightings,
  createMissingSourceReport,
} from "./inventory/pipeline-sightings";

/** Each source keeps ordered waves while other sources and fit advance independently. */
export function createSearchPipeline(input: PipelineInput) {
  const { deps, signal, settings, sources } = input;
  const durable = createSearchSourcesStore(deps.store);
  const { noteMissingSource, missingSourceSkipped } =
    createMissingSourceReport(input);
  const record = deps.store.searches.get(input.searchId);

  const countPreviouslySaved = createKnownSightings(input, durable, record);
  const startedAt = record?.startedAt;
  const cutoff =
    settings.postedWithin === "any"
      ? null
      : (startedAt ? Date.parse(startedAt) : Date.now()) -
        (settings.postedWithin === "week" ? 7 : 30) * 86_400_000;

  const evidence = createCardEvidenceState();
  const save = createPipelineSave(input, durable, evidence, {
    noteMissingSource,
    countPreviouslySaved,
  });
  const finishRead = createFinishRead(input, durable, evidence, {
    save,
    noteMissingSource,
  });
  const rateLimits = createPipelineReadRequeue(input, noteMissingSource);
  const { queueReads, readsInFlight, checkReadError } = createPipelineReadQueue(
    deps,
    signal,
  );
  const reads = createPipelineListingReads(
    input,
    durable,
    {
      countPreviouslySaved,
      noteMissingSource,
      finishRead,
      queueIndex: (card, url) => directories.queueIndex(card, url),
    },
    rateLimits.splitRateLimited,
  );
  const nested = new Set<string>();
  const restored = new Map<string, Set<string>>();
  const queue = durable.cardQueue(input.searchId, (card) =>
    nested.has(`${card.sourceId}\n${card.url}`),
  );

  const screen = createPipelineScreening(
    input,
    { durable, queueReads },
    reads,
    { noteMissingSource, countPreviouslySaved, cutoff },
  );
  const waves = createCardWaves(
    signal,
    screen,
    concurrency(deps.concurrency?.sources, 12),
    {
      ...queue,
      // A settled partial source may be awaiting its own 429 continuation.
      counts: () => queue.counts().filter(([id]) => sources.has(id)),
    },
  );

  const directories = createPipelineDirectories(input, queueReads, {
    finishRead,
    noteMissingSource,
    accept: (source, cards, fromDirectory) =>
      acceptance.accept(source, cards, fromDirectory),
  });
  const acceptance = createPipelineCardAcceptance(
    input,
    { waves, nested, restored },
    evidence,
    save,
  );
  const collection = createPipelineCollection(
    input,
    durable,
    { queue, nested, restored, waves },
    directories,
  );
  return {
    start: () => waves.push([]),
    // Only a completed site clears its durable URLs. Partial sites need the
    // previous evidence when Keep reading revisits a saved or pending URL.

    releaseCardEvidence(source: SourceWork) {
      acceptance.releaseCardEvidence(
        source,
        rateLimits.rateLimitRequeueAttempts,
      );
    },
    hasPendingDirectories: directories.hasPendingDirectories,
    restore: collection.restore,
    finishCollection: collection.finishCollection,
    accept: acceptance.accept,
    /** Screening and every queued read; a read may find an index and add cards. */
    async drain() {
      // A collector that threw before returning an inventory cannot prove
      // removal. Release its pending reads as well.
      for (const id of restored.keys()) {
        const source = sources.get(id);
        if (source) await this.finishCollection(source);
      }
      for (;;) {
        await waves.drain();
        if (readsInFlight.size) {
          await abortable(Promise.all([...readsInFlight]), signal);
          continue;
        }

        if (rateLimits.deferredRateLimited.size) {
          rateLimits.requeue({ queueReads, ...reads });
          if (readsInFlight.size) continue;
        }
        break;
      }

      checkReadError();
    },
    missingSourceSkipped,
  };
}
