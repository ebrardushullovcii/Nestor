import { traceEvent } from "@nestor/core/run-trace";
import type {
  PipelineInput,
  PipelineStore,
  PipelineWaves,
} from "../discovery/pipeline-context";
import type { createPipelineDirectories } from "./pipeline-directories";
import { type SourceWork } from "../run/source-work";

export function createPipelineCollection(
  input: Pick<PipelineInput, "deps" | "searchId" | "fits" | "write">,
  durable: PipelineStore,
  queueState: {
    queue: ReturnType<PipelineStore["cardQueue"]>;
    nested: Set<string>;
    restored: Map<string, Set<string>>;
    waves: Pick<PipelineWaves, "drop" | "push">;
  },
  directories: Pick<
    ReturnType<typeof createPipelineDirectories>,
    "restoreDirectories" | "clearDirectories"
  >,
) {
  const { deps } = input;
  const { queue, nested, restored, waves } = queueState;
  return {
    restore(this: void, source: SourceWork, retry = false) {
      const id = source.target.id;
      if (retry) {
        queue.reopen(id);

        directories.clearDirectories(id);
      }
      // What this search had finished on the site before a restart.
      source.pageLog = durable.pageLog(input.searchId, id);
      source.navigation = {
        read: (startUrl) => durable.navigation(input.searchId, id, startUrl),
        save: (startUrl, progress) =>
          durable.saveNavigation(input.searchId, id, startUrl, progress),
      };
      source.browserReads = new Set(
        durable.deferredBrowserUrls(input.searchId, id),
      );
      const directoriesList = durable.directories(
        input.searchId,
        source.target,
      );
      const root = new Set<string>();
      for (const card of durable.restoredCards(input.searchId, id)) {
        source.urls.add(card.url);
        // A root list cannot retire a directory's postings, even after
        // collection finished. Old queues have no per-card origin.
        if (!card.pending) continue;
        if (card.nested ?? directoriesList.length)
          nested.add(`${id}\n${card.url}`);
        else root.add(card.url);
      }
      if (root.size) {
        restored.set(id, root);
        queue.hold(id);
      }

      directories.restoreDirectories(source, directoriesList);
      source.row.cards = source.urls.size;
      for (const { outcome, total } of durable.cardOutcomes(
        input.searchId,
        id,
      )) {
        source.processed += total;
        source.screened += total;
        if (
          outcome === "related" ||
          outcome === "related_full" ||
          outcome === "related_removed"
        )
          source.row.related += total;
        if (outcome === "related_full" && source.row.fullReads != null)
          source.row.fullReads += total;
        if (outcome === "unrelated") source.row.unrelated += total;
        if (outcome === "seen") source.row.seen += total;
        if (outcome === "removed" || outcome === "related_removed")
          source.removed += total;
        if (outcome === "outside_window")
          source.row.outsideWindow = (source.row.outsideWindow ?? 0) + total;
      }
    },
    /**
     * A complete fresh inventory is the site's current list. Cards an
     * interrupted run queued that it no longer lists are gone from the site:
     * drop those still waiting instead of reading each one.
     */
    async finishCollection(
      this: void,
      source: SourceWork,
      live?: ReadonlySet<string>,
      options?: { listsOnlyActiveOpenings?: boolean },
    ) {
      const id = source.target.id;
      if (live && options?.listsOnlyActiveOpenings) {
        const feedRead = deps.store.recordActiveFeedRead({
          sourceId: id,
          liveUrls: live,
        });
        if (feedRead.changedJobIds.length) {
          const toFit = feedRead.changedJobIds.filter((jobId) => {
            const job = deps.store.getJobForFit(jobId);
            return Boolean(
              job &&
              job.stage === "found" &&
              !job.stageNote?.startsWith("Closed:"),
            );
          });
          if (toFit.length) input.fits.enqueue(toFit);
        }
      }
      const urls = restored.get(id);
      if (!urls) return;
      restored.delete(id);
      const dropped = live
        ? waves.drop(
            id,
            [...urls].filter((url) => !live.has(url)),
          )
        : [];
      queue.release(id);
      await waves.push([]);
      if (!dropped.length) return;
      for (const url of dropped) source.urls.delete(url);
      source.row.cards -= dropped.length;
      traceEvent("search_queue_refreshed", {
        sourceId: source.target.id,
        restored: urls.size,
        dropped: dropped.length,
      });
      input.write(source);
    },
  };
}
