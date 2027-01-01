import { z } from "zod";
import {
  parseToolArguments,
  type AgentLoopToolContext,
  type AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import {
  DeferredDiscoveryWorkSchema,
  EmployerPageLocationQuoteSchema,
} from "@nestor/contracts";
import { emptyKnownViewCounts, postingUrlKey } from "../shared/known-postings";
import {
  buildKnownExtractionNotes,
  filterStructuredKnownItemsForExtraction,
} from "./known-listing-coverage";
import { summarizeObservedPageDates } from "../shared/observed-dates";
import type { SearchRun } from "./search-run";
import {
  jobKey,
  asStringList,
  recordListingRead,
  emit,
  checkpoint,
  describeSave,
} from "./run-records";
import { configuredRecencyWindowDays } from "./first-page";
import {
  type PageRejections,
  type PageSaveRequest,
  PageSave,
  flushStreamingCheckpoints,
  readPagePostings,
} from "./page-read";
import {
  ingestExtracted,
  recordRequestedRejection,
  setKnownPostingsAside,
} from "./page-save";
import { buildExtractionSelectionContext } from "./selection-context";

export const deferredSchema = z.array(DeferredDiscoveryWorkSchema).optional();

/** The listings the model ruled out. A malformed or repeated one is set aside and reported. */
export function readPageRejections(
  run: SearchRun,
  input: {
    args: Record<string, unknown>;
    pageUrl: string;
    rejections: PageRejections;
  },
) {
  const { args, pageUrl, rejections } = input;
  // A malformed or repeated rejection is set aside and reported; it never
  // costs the page read (one repeated address used to refuse the whole
  // call, and the model then scrolled the page for a dozen turns).
  const setAside: string[] = [];
  for (const rawRejection of Array.isArray(args.rejected)
    ? args.rejected
    : []) {
    const row =
      rawRejection && typeof rawRejection === "object"
        ? (rawRejection as Record<string, unknown>)
        : {};
    const category = run.rejectionCategories.schema.safeParse(row.category);
    const url =
      typeof row.url === "string" && row.url.trim()
        ? URL.parse(row.url, pageUrl)
        : null;
    if (
      !url ||
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      !category.success ||
      typeof row.reason !== "string" ||
      !row.reason.trim()
    ) {
      setAside.push(
        typeof row.url === "string" && row.url ? row.url : "(no address)",
      );
      continue;
    }
    const key = postingUrlKey(url.href);
    if (rejections.has(key)) continue;
    const exclusionKind =
      row.exclusionKind === "duplicate" ||
      row.exclusionKind === "cooldown" ||
      row.exclusionKind === "language"
        ? row.exclusionKind
        : undefined;
    rejections.set(key, {
      category: category.data,
      reason: row.reason.trim(),
      ...(exclusionKind ? { exclusionKind } : {}),
    });
  }
  return setAside;
}

/** Listings that are already saved are left out before the page is read. */
export async function leaveOutKnownListings(
  run: SearchRun,
  input: {
    pageType: "job_detail" | "search_results";
    pageText: string;
    rejections: PageRejections;
    pageUrl: string;
  },
) {
  const { pageType, rejections, pageUrl } = input;
  let { pageText } = input;
  let savedListingsSkipped = 0;
  let allStructuredItemsKnown = false;
  let omittedKnownCounts = emptyKnownViewCounts();
  if (!run.isSourceCheck && pageType === "search_results") {
    // Skip already-complete / locked DB cards and cards saved earlier in
    // this run before LLM extraction to avoid wasted tokens and summary drift.
    const filtered = await filterStructuredKnownItemsForExtraction({
      pageText,
      lookupKnownUrls: run.config.lookupKnownUrls,
      sourceId: run.sourceIdForKnownLookup,
      knownKeys: run.known,
      pendingMechanical: run.pendingMechanical,
      rejectedUrlKeys: new Set(rejections.keys()),
    });
    pageText = filtered.pageText;
    savedListingsSkipped = filtered.savedListingsSkipped;
    omittedKnownCounts = filtered.counts;
    allStructuredItemsKnown = filtered.allStructuredItemsKnown;
    for (const norm of filtered.omittedNormalizedUrls) {
      const key = `url:${norm}`;
      if (run.duplicateKeys.has(key)) continue;
      run.duplicateKeys.add(key);
      run.duplicateListings += 1;
      run.duplicateListingPageUrls.push(pageUrl);
    }
  }
  return {
    savedListingsSkipped,
    allStructuredItemsKnown,
    omittedKnownCounts,
    pageText,
  };
}

/** One read of the open page: what it lists, what the model ruled out, and what was saved. */
export async function extractPageJobs(
  run: SearchRun,
  raw: string,
  context: AgentLoopToolContext,
): Promise<AgentLoopToolOutcome> {
  const args = parseToolArguments(raw);
  const deferred = deferredSchema.safeParse(args.deferredWork);
  if (!deferred.success) return { kind: "ok", content: deferred.error.message };
  const pageType =
    args.pageType === "job_detail" ? "job_detail" : "search_results";
  const observation = await run.pageTools.observe();
  if (!observation.url) {
    return { kind: "ok", content: "There is no page to read yet." };
  }
  const pageUrl = observation.url;
  const employerLocation = EmployerPageLocationQuoteSchema.optional().safeParse(
    run.isPreWriterVerification ? args.employerPageLocation : undefined,
  );
  if (!employerLocation.success)
    return { kind: "ok", content: employerLocation.error.message };
  const rejections: PageRejections = new Map();
  if (args.rejected !== undefined && !Array.isArray(args.rejected))
    return {
      kind: "ok",
      content:
        "Nothing changed. Supply rejected listing URLs with categories and reasons.",
    };
  const setAside = readPageRejections(run, { args, pageUrl, rejections });
  const maxJobs =
    typeof args.maxJobs === "number"
      ? Math.max(1, Math.floor(args.maxJobs))
      : 20;
  let pageText =
    pageType === "search_results" && run.hands.readLinkedText
      ? observation.bodyTextExcerpt
      : await run.hands.readText();
  recordListingRead(run, pageUrl, observation.bodyTextExcerpt);
  const answer = await leaveOutKnownListings(run, {
    pageType,
    pageText,
    rejections,
    pageUrl,
  });
  const { savedListingsSkipped, allStructuredItemsKnown, omittedKnownCounts } =
    answer;
  pageText = answer.pageText;
  const selectionContext = !run.isSourceCheck
    ? buildExtractionSelectionContext(
        run.config,
        [...rejections].map(([url, rejection]) => ({
          url,
          ...rejection,
        })),
        run.today,
      )
    : null;
  emit(run, "extract_jobs", `Reading the jobs on ${pageUrl}.`);
  const retryingPage = run.pendingPageReads.has(pageUrl);
  run.pendingPageReads.set(pageUrl, 1);
  // Keep the observed next steps even if this extraction is interrupted.
  if (run.config.inventoryOnly) {
    const updatedWork = Array.isArray(args.remainingWork);
    if (updatedWork) run.remainingWork = asStringList(args.remainingWork);
    if (deferred.data) run.deferredWork = deferred.data;
    if (!retryingPage || updatedWork || deferred.data) await checkpoint(run);
  }
  return saveExtractedJobs(run, {
    observation,
    pageUrl,
    pageType,
    maxJobs,
    pageText,
    rejections,
    setAside,
    employerLocation: employerLocation.data,
    selectionContext,
    savedListingsSkipped,
    allStructuredItemsKnown,
    omittedKnownCounts,
    context,
  });
}

/** What the model reads back after a page read. */
export function describePageSave(
  page: PageSave,
  input: {
    savedListingsSkipped: number;
    extractedKnownExactCount: number;
    extractedKnownExactPostingKeys: Set<string>;
    pageRead: Awaited<ReturnType<typeof readPagePostings>>;
    found: Awaited<ReturnType<typeof readPagePostings>>["found"];
    omittedKnownCounts: ReturnType<typeof emptyKnownViewCounts>;
    extractedKnownAnnotations: string[];
    observedDateSummary: string | null;
    setAside: string[];
    unread: number;
    ignoredBefore: number;
  },
): AgentLoopToolOutcome {
  const {
    savedListingsSkipped,
    extractedKnownExactCount,
    extractedKnownExactPostingKeys,
    pageRead,
    found,
    omittedKnownCounts,
    extractedKnownAnnotations,
    observedDateSummary,
    setAside,
    unread,
    ignoredBefore,
  } = input;
  const totalAlreadyKnownOnPage =
    savedListingsSkipped + extractedKnownExactCount;
  const netNewAddedOnPage = page.added.filter(
    (job) =>
      !job.searchRejection && !extractedKnownExactPostingKeys.has(jobKey(job)),
  ).length;
  const paginationProgressNote =
    !page.run.isSourceCheck &&
    !page.run.config.requestedListing &&
    page.pageType === "search_results" &&
    pageRead.unreadParts === 0
      ? page.run.paginationProgress.recordPage({
          pageKey: page.pageUrl,
          observedListings: found,
          addedCount: netNewAddedOnPage,
          skippedAlreadySavedCount: totalAlreadyKnownOnPage,
          referenceDate: page.run.now(),
        })
      : null;
  const {
    knownBreakdownDetail,
    coverageSummary,
    annotationsNote,
    skippedNote,
  } = buildKnownExtractionNotes({
    counts: omittedKnownCounts,
    annotations: extractedKnownAnnotations,
    savedListingsSkipped,
    foundCount: found.length,
    isQuickSearch:
      page.run.config.promptContext.searchRequest?.depth === "quick",
  });
  const notes = [
    observedDateSummary,
    paginationProgressNote,
    coverageSummary,
    annotationsNote,
    skippedNote,
    pageRead.unreadParts > 0
      ? `${pageRead.unreadParts} part${pageRead.unreadParts === 1 ? "" : "s"} of this page could not be read: ${pageRead.readFailures.join("; ")}. Reading the page again tries ${pageRead.unreadParts === 1 ? "it" : "them"} again.`
      : null,
    pageRead.rereadOnly
      ? "This page's listings were all read before in this search and have not changed; reading it again finds nothing new. Scrolling only helps if more listings load."
      : null,
    setAside.length > 0
      ? `These rejections were set aside because they repeated an address or lacked a category or reason: ${setAside.join("; ")}.`
      : null,
  ];
  return {
    kind: "ok",
    content:
      found.length === 0 && page.added.length === 0
        ? [
            unread > 0
              ? "This page read is incomplete; it does not establish that there are no jobs. Call extract_jobs again to retry unread parts."
              : savedListingsSkipped > 0
                ? `No new postings were read from this page. Already-saved cards${knownBreakdownDetail} were omitted before reading.`
                : "No job postings could be read from this page. If jobs are visible, they may load on scroll or sit behind a control; if not, this is not a listings page.",
            ...notes,
          ]
            .filter((line): line is string => line !== null)
            .join("\n")
        : [
            describeSave(
              page.run,
              page.added,
              Math.max(found.length, page.added.length),
              page.run.outsideCatalogAttempts - ignoredBefore,
            ),
            page.unmatchedRejections.size > 0
              ? `These rejections matched no listing read on this page, so they were not recorded: ${[...page.unmatchedRejections].join("; ")}. Use the listing address exactly as shown on the page.`
              : null,
            ...notes,
          ]
            .filter((line): line is string => line !== null)
            .join("\n"),
    progress: page.added.length > 0,
  };
}

async function saveExtractedJobs(
  run: SearchRun,
  request: PageSaveRequest,
): Promise<AgentLoopToolOutcome> {
  const page = new PageSave(run, request);
  const { setAside, savedListingsSkipped, omittedKnownCounts } = request;

  const ignoredBefore = page.run.outsideCatalogAttempts;
  const pageRead = await readPagePostings(page);
  if (page.pageType === "job_detail") {
    ingestExtracted(page, pageRead.found);
    recordRequestedRejection(page, pageRead);
  }
  await flushStreamingCheckpoints(page);
  const unread = pageRead.unreadParts;
  const unreadBefore = page.run.pendingPageReads.get(page.pageUrl);
  if (unread > 0) page.run.pendingPageReads.set(page.pageUrl, unread);
  else page.run.pendingPageReads.delete(page.pageUrl);
  const unreadChanged =
    page.run.pendingPageReads.get(page.pageUrl) !== unreadBefore;
  const found = pageRead.found;
  const {
    extractedKnownExactCount,
    extractedKnownExactPostingKeys,
    extractedKnownAnnotations,
  } = await setKnownPostingsAside(page, found, omittedKnownCounts);
  const needsFinalCheckpoint =
    page.run.config.inventoryOnly ||
    page.added.length > page.lastCheckpointedAddedCount ||
    (page.lastCheckpointedAddedCount > 0 && unreadChanged);
  if (needsFinalCheckpoint) await checkpoint(page.run);
  emit(
    page.run,
    "extract_jobs",
    describeSave(page.run, page.added, found.length).split("\n")[0] ?? "Saved.",
  );
  const observedDateSummary =
    !page.run.isSourceCheck && page.pageType === "search_results"
      ? summarizeObservedPageDates(
          found,
          configuredRecencyWindowDays(page.run.config),
          page.run.now(),
        )
      : null;
  return describePageSave(page, {
    savedListingsSkipped,
    extractedKnownExactCount,
    extractedKnownExactPostingKeys,
    pageRead,
    found,
    omittedKnownCounts,
    extractedKnownAnnotations,
    observedDateSummary,
    setAside,
    unread,
    ignoredBefore,
  });
}
