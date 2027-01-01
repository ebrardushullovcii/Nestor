import { verificationIsPrivate } from "@nestor/core/run-trace";
import { withWarmSearchCache } from "../model/warm-search-cache";
import { type ExtractedJobs } from "./search-run";
import { emit, checkpoint, describeSave } from "./run-records";
import { detailReadText, readResultsPage, readWithLiveness } from "./page-text";
import type { PageSave } from "./page-save";
import { ingestExtracted } from "./page-save";

function read(
  page: PageSave,
  pageText: string,
  jobs: number,
  excludedCanonicalUrls: readonly string[] = [],
) {
  const send = () =>
    readWithLiveness((turnOptions) => {
      page.context.onProgress?.();
      return page.run.input.jobExtractor.extractJobsFromPage({
        pageText,
        pageUrl: page.pageUrl,
        pageType: page.pageType,
        maxJobs: jobs,
        excludedCanonicalUrls,
        ...(page.selectionContext
          ? { selectionContext: page.selectionContext }
          : {}),
        signal: turnOptions.signal,
        onStreamEvent: (event) => {
          turnOptions.onStreamEvent(event);
          page.context.onProgress?.();
        },
      });
    }, page.context.signal);
  // The provider already coordinates cache warming for parallel parts.
  // Waiting here too held the entire page behind one slow extraction.
  if (page.pageType === "search_results") return send();
  const warmSignal = page.run.input.signal ?? page.context.signal;
  const pageTypeKey = JSON.stringify(["extractJobsFromPage"]);
  const leadKey = page.selectionKey
    ? JSON.stringify(["extractJobsFromPage", page.selectionKey])
    : undefined;
  return withWarmSearchCache(
    page.run.input.jobExtractor,
    warmSignal,
    pageTypeKey,
    () =>
      leadKey
        ? withWarmSearchCache(
            page.run.input.jobExtractor,
            warmSignal,
            leadKey,
            send,
          )
        : send(),
  );
}

function triggerStreamingCheckpoint(page: PageSave) {
  if (!page.run.config.onCheckpoint || verificationIsPrivate()) return;
  page.checkpointDirty = true;
  if (page.checkpointPump) return;
  page.checkpointPump = (async () => {
    try {
      while (page.checkpointDirty) {
        page.checkpointDirty = false;
        const countSnapshot = page.added.length;
        await checkpoint(page.run);
        page.lastCheckpointedAddedCount = countSnapshot;
      }
    } catch (error) {
      page.streamingCheckpointError =
        error instanceof Error ? error : new Error(String(error));
      page.checkpointDirty = false;
    } finally {
      page.checkpointPump = null;
    }
  })();
}

export async function flushStreamingCheckpoints(page: PageSave): Promise<void> {
  if (page.checkpointPump) await page.checkpointPump;
  if (page.streamingCheckpointError) throw page.streamingCheckpointError;
}

export async function readPagePostings(page: PageSave) {
  if (page.allStructuredItemsKnown) {
    return {
      found: [] as ExtractedJobs,
      unreadParts: 0,
      readFailures: [] as string[],
      rereadOnly: false,
    };
  }
  if (page.cachedWholePage) {
    if (page.pageType === "search_results") {
      ingestExtracted(page, page.cachedWholePage);
    }
    return {
      found: page.cachedWholePage,
      unreadParts: 0,
      readFailures: [],
      rereadOnly: true,
    };
  }
  const freshRead =
    page.pageType === "job_detail"
      ? {
          found: await read(
            page,
            detailReadText(page.observation, page.pageText),
            page.maxJobs,
          ),
          unreadParts: 0,
          readFailures: [],
          rereadOnly: false,
        }
      : await readResultsPage(
          page.run,
          page.observation,
          page.pageText,
          (...args) => read(page, ...args),
          page.extractionContextKey,
          page.selectionContext?.length ?? 0,
          page.context.signal,
          (partJobs, { moreWorkRemaining }) => {
            const partAdded = ingestExtracted(page, partJobs);
            if (partAdded > 0 && moreWorkRemaining) {
              emit(
                page.run,
                "extract_jobs",
                describeSave(page.run, page.added, page.added.length).split(
                  "\n",
                )[0] ?? "Saved.",
              );
              triggerStreamingCheckpoint(page);
            }
          },
        );
  if (freshRead.unreadParts === 0 && freshRead.readFailures.length === 0) {
    const allLinkedOnPage =
      page.pageType === "search_results" &&
      freshRead.found.length > 0 &&
      freshRead.found.every(
        (job) =>
          page.visiblePageLinks.some(
            (link) => link.href === job.canonicalUrl,
          ) ||
          (Boolean(page.run.hands.readLinkedText) &&
            page.pageText.includes(job.canonicalUrl)),
      );
    page.run.wholePageReadCache.set(page.wholePageContentHash, {
      pageUrl: page.pageUrl,
      found: freshRead.found,
      allLinkedOnPage,
    });
  }
  return freshRead;
}
