import type { z } from "zod";
import { verificationIsPrivate } from "@nestor/core/run-trace";
import type { EmployerPageLocationQuoteSchema } from "@nestor/contracts";
import {
  type ListingRejectionCategorySchema,
  type JobPosting,
} from "@nestor/contracts";
import type { AgentLoopToolContext } from "@nestor/agent-runtime";
import type { ApplyFormObservation } from "../../apply/types";
import type { emptyKnownViewCounts } from "../shared/known-postings";
import { withWarmSearchCache } from "../model/warm-search-cache";
import { withoutRepeatedBlocks } from "../model/repeated-text";
import type { SearchRun } from "./search-run";
import { type ExtractedJobs } from "./search-run";
import { emit, checkpoint, describeSave } from "./run-records";
import { detailReadText, readResultsPage, readWithLiveness } from "./page-text";
import { ingestExtracted } from "./page-save";
import {
  EXTRACTION_DYNAMIC_KEYS,
  EXTRACTION_SITE_SCOPED_KEYS,
  canonicalizeSelectionValue,
} from "./selection-context";
import { fingerprint } from "../shared/job-identity";

/**
 * The most postings one page read returns (the provider's own cap for a
 * results page). A part that comes back full may hold more, so it is read
 * again in halves.
 */
export const PART_MAX_JOBS = 60;

export const PART_MIN_SPLIT_CHARS = 600;

export const PAGE_READ_CONCURRENCY = 6;

/** Listings the model ruled out on the page, by their address. */
export type PageRejections = Map<
  string,
  {
    category: ReturnType<typeof ListingRejectionCategorySchema.parse>;
    reason: string;
    exclusionKind?: "duplicate" | "cooldown" | "language";
  }
>;

/** The part of the selection facts that stays the same between pages, so parallel reads can share one warmed prefix. */
function stableSelectionKey(
  selectionContext: string | null,
): string | undefined {
  if (!selectionContext) return undefined;
  try {
    const parsed: unknown = JSON.parse(selectionContext);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return selectionContext;
    }
    const byKey = (a: [string, unknown], b: [string, unknown]) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    const entries = Object.entries(parsed as Record<string, unknown>);
    const sharedEntries = entries
      .filter(
        ([key]) =>
          !EXTRACTION_DYNAMIC_KEYS.has(key) &&
          !EXTRACTION_SITE_SCOPED_KEYS.has(key),
      )
      .sort(byKey);
    const siteEntries = entries
      .filter(([key]) => EXTRACTION_SITE_SCOPED_KEYS.has(key))
      .sort(byKey);
    const stableEntries = [...sharedEntries, ...siteEntries].map(
      ([key, value]) => [key, canonicalizeSelectionValue(value)],
    );
    return stableEntries.length > 0
      ? JSON.stringify(Object.fromEntries(stableEntries))
      : undefined;
  } catch {
    return selectionContext;
  }
}

/** What one page read was started with. */
/** The page to read postings from, and what the model already decided about it. */
export interface PageSaveRequest {
  readonly observation: ApplyFormObservation;
  readonly pageUrl: string;
  readonly pageType: "search_results" | "job_detail";
  readonly maxJobs: number;
  readonly pageText: string;
  readonly rejections: PageRejections;
  readonly employerLocation:
    | z.infer<typeof EmployerPageLocationQuoteSchema>
    | undefined;
  readonly selectionContext: string | null;
  readonly allStructuredItemsKnown: boolean;
  readonly context: AgentLoopToolContext;

  readonly setAside: string[];
  readonly savedListingsSkipped: number;
  readonly omittedKnownCounts: ReturnType<typeof emptyKnownViewCounts>;
}

class PageSaveStart {
  readonly observation: ApplyFormObservation;
  readonly pageUrl: string;
  readonly pageType: "search_results" | "job_detail";
  readonly maxJobs: number;
  readonly pageText: string;
  readonly rejections: PageRejections;
  readonly employerLocation:
    | z.infer<typeof EmployerPageLocationQuoteSchema>
    | undefined;
  readonly selectionContext: string | null;
  readonly allStructuredItemsKnown: boolean;
  readonly context: AgentLoopToolContext;

  constructor(
    readonly run: SearchRun,
    request: PageSaveRequest,
  ) {
    this.observation = request.observation;
    this.pageUrl = request.pageUrl;
    this.pageType = request.pageType;
    this.maxJobs = request.maxJobs;
    this.pageText = request.pageText;
    this.rejections = request.rejections;
    this.employerLocation = request.employerLocation;
    this.selectionContext = request.selectionContext;
    this.allStructuredItemsKnown = request.allStructuredItemsKnown;
    this.context = request.context;
  }
}

/** Everything one page read remembers while its postings are saved. */
export class PageSave extends PageSaveStart {
  readonly selectionKey = stableSelectionKey(this.selectionContext);

  // A rejection whose address matches nothing read here is reported back,
  // never a reason to drop the rest of the page's saves.
  readonly unmatchedRejections = new Set(this.rejections.keys());

  readonly added: JobPosting[] = [];

  lastCheckpointedAddedCount = 0;

  checkpointPump: Promise<void> | null = null;

  checkpointDirty = false;

  streamingCheckpointError: Error | null = null;

  readonly visiblePageLinks = this.observation.links
    .filter((link) => link.visible)
    .map(({ label, href }) => ({ label, href }));

  readonly extractionContextKey = fingerprint({
    selectionContext: this.selectionContext ?? null,
    rejections: [...this.rejections.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  });

  readonly wholePageContentHash = (() => {
    const origin = URL.parse(this.pageUrl)?.origin ?? this.pageUrl;
    if (this.pageType === "job_detail") {
      return fingerprint({
        pageType: this.pageType,
        pageUrl: this.pageUrl,
        detailText: detailReadText(this.observation, this.pageText),
        maxJobs: this.maxJobs,
        extractionContextKey: this.extractionContextKey,
      });
    }
    const normalizedText = this.run.hands.readLinkedText
      ? this.pageText
      : withoutRepeatedBlocks(this.pageText);
    return fingerprint({
      pageType: this.pageType,
      origin,
      ...(this.visiblePageLinks.length === 0 && !this.run.hands.readLinkedText
        ? { pageUrl: this.pageUrl }
        : {}),
      pageText: normalizedText,
      links: this.run.hands.readLinkedText ? [] : this.visiblePageLinks,
      extractionContextKey: this.extractionContextKey,
    });
  })();

  readonly cachedWholePageEntry = this.run.wholePageReadCache.get(
    this.wholePageContentHash,
  );

  readonly cachedWholePage =
    this.cachedWholePageEntry &&
    (this.cachedWholePageEntry.pageUrl === this.pageUrl ||
      this.cachedWholePageEntry.allLinkedOnPage)
      ? this.cachedWholePageEntry.found
      : undefined;
}

export function read(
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

export function triggerStreamingCheckpoint(page: PageSave) {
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
