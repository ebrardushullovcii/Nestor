import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  modelConversationKeys,
  parseUsageSiteId,
  withModelUsageContext,
} from "@nestor/ai-providers";
import { followBoardApplyLinks } from "./follow-apply-links";
import { withTraceScope } from "@nestor/core/run-trace";
import { readListings } from "@nestor/browser-agent";
import { type ListingCard, type ReadListingResult } from "@nestor/contracts";
import { type JobSearchEngine } from "../discovery/engine-contract";
import type { createEnginePageReader } from "./engine-page-reader";
import {
  scopeBrowserDetail,
  scopePassiveBrowserChunk,
  passiveBrowserChunks,
  readPassiveBrowserChunk,
  splitBrowserChunk,
  readBrowserDetail,
  retainBrowserDetail,
} from "./engine-browser-detail";
import {
  type ListingSearchEngineDeps,
  type SearchModel,
} from "../discovery/engine-dependencies";

type ReadInput = Parameters<JobSearchEngine["readListings"]>[0];
type ReadPage = ReturnType<typeof createEnginePageReader>["readPage"];

export function bindListingReads(
  deps: ListingSearchEngineDeps,
  model: SearchModel,
  { readPage }: Pick<ReturnType<typeof createEnginePageReader>, "readPage">,
): JobSearchEngine["readListings"] {
  return async (input) => {
    const { onRead, ...request } = input;
    const batchSourceIds = [
      ...new Set(input.cards.map((card) => card.sourceId)),
    ];
    const batchSiteId =
      batchSourceIds.length === 1 ? parseUsageSiteId(batchSourceIds[0]) : null;
    if (input.lane !== "browser" || !input.context) {
      if (!onRead)
        return followBoardApplyLinks(
          await readHttpListings(
            request,
            { batchSiteId, batchSourceIds },
            model,
            readPage,
          ),
          readPage,
          input.signal,
        );
      // Each finished group is handed over with its apply links followed,
      // before the other groups end.
      const all: ReadListingResult = { jobs: [], failures: [] };
      await readHttpListingGroups(
        request,
        { batchSiteId, batchSourceIds, all, onRead, input },
        model,
        readPage,
      );
      return all;
    }
    const context = input.context;
    const result: ReadListingResult = { jobs: [], failures: [] };
    const keep = async (
      cards: readonly ListingCard[],
      part: ReadListingResult,
    ) => {
      const kept = onRead
        ? await followBoardApplyLinks(part, readPage, input.signal)
        : part;
      result.jobs.push(...kept.jobs);
      result.failures.push(...kept.failures);
      if (kept.indexes?.length) (result.indexes ??= []).push(...kept.indexes);
      if (kept.closed?.length) (result.closed ??= []).push(...kept.closed);
      await onRead?.(cards, kept);
    };
    const passiveChunks = passiveBrowserChunks(input, deps);
    for (const chunk of passiveChunks) {
      input.signal.throwIfAborted();
      const chunkScope = scopePassiveBrowserChunk(chunk);
      const passive = deps.browserRuntime.readRenderedPage
        ? await readPassiveBrowserChunk(
            { chunk, input, ...chunkScope },
            model,
            readPage,
          )
        : null;
      const { escalatingUrls, settledCards, escalatingCards } =
        splitBrowserChunk(chunk, passive, deps);
      if (passive && settledCards.length > 0) {
        const settledResult: ReadListingResult =
          escalatingCards.length === 0
            ? passive
            : {
                jobs: passive.jobs,
                failures: passive.failures.filter(
                  (failure) => !escalatingUrls.has(failure.url),
                ),
                ...(passive.indexes?.length
                  ? { indexes: passive.indexes }
                  : {}),
                ...(passive.closed?.length ? { closed: passive.closed } : {}),
              };
        await keep(settledCards, settledResult);
      }
      for (const card of escalatingCards) {
        input.signal.throwIfAborted();
        // One listing's complete result, handed over when onRead is given.
        const own: ReadListingResult = { jobs: [], failures: [] };
        const detailScope = scopeBrowserDetail(card);

        try {
          const discovery = await readBrowserDetail(
            card,
            passive,
            { input, context, ...detailScope },
            deps,
          );
          retainBrowserDetail(own, card, discovery);
        } catch (error) {
          input.signal.throwIfAborted();
          if (
            getRejectedModelRequest(error) ||
            getAiProviderAccessFailure(error)
          )
            throw error;
          own.failures.push({
            url: card.url,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
        await keep([card], own);
      }
    }
    return onRead
      ? result
      : followBoardApplyLinks(result, readPage, input.signal);
  };
}

type BatchScope = {
  batchSiteId: ReturnType<typeof parseUsageSiteId>;
  batchSourceIds: Array<ListingCard["sourceId"]>;
};

function readHttpListings(
  request: Omit<ReadInput, "onRead">,
  { batchSiteId, batchSourceIds }: BatchScope,
  { client, onUsage, modelContext }: SearchModel,
  readPage: ReadPage,
) {
  return withModelUsageContext(
    { siteId: batchSiteId, jobId: null, applicationId: null },
    () =>
      withTraceScope(
        {
          sourceId: undefined,
          sourceUrl: undefined,
          sourceIds: batchSourceIds,
        },
        () =>
          readListings({
            client,
            conversationKey: modelConversationKeys.listingPageReading(),
            onUsage,
            ...request,
            readPage,
            ...modelContext(),
          }),
      ),
  );
}

function readHttpListingGroups(
  request: Omit<ReadInput, "onRead">,
  {
    batchSiteId,
    batchSourceIds,
    all,
    onRead,
    input,
  }: BatchScope & {
    all: ReadListingResult;
    onRead: NonNullable<ReadInput["onRead"]>;
    input: ReadInput;
  },
  { client, onUsage, modelContext }: SearchModel,
  readPage: ReadPage,
) {
  return withModelUsageContext(
    { siteId: batchSiteId, jobId: null, applicationId: null },
    () =>
      withTraceScope(
        {
          sourceId: undefined,
          sourceUrl: undefined,
          sourceIds: batchSourceIds,
        },
        () =>
          readListings({
            client,
            conversationKey: modelConversationKeys.listingPageReading(),
            onUsage,
            ...request,
            readPage,
            ...modelContext(),
            onRead: async (cards, part) => {
              const followed = await followBoardApplyLinks(
                part,
                readPage,
                input.signal,
              );
              all.jobs.push(...followed.jobs);
              all.failures.push(...followed.failures);
              if (followed.indexes?.length)
                (all.indexes ??= []).push(...followed.indexes);
              if (followed.closed?.length)
                (all.closed ??= []).push(...followed.closed);
              await onRead(cards, followed);
            },
          }),
      ),
  );
}
