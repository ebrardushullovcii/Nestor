import { type ModelTokenUsage } from "@nestor/contracts";

import { type JobSearchEngine } from "./discovery/engine-contract";
import { createEnginePageReader } from "./posting-reads/engine-page-reader";
import { bindCardScreening } from "./discovery/engine-screening";
import { bindSourceCollection } from "./inventory/engine-source-collection";
import { bindListingReads } from "./posting-reads/engine-listing-reads";
import { bindFitJudging } from "./fit-queue/engine-fit-judging";
import { type ListingSearchEngineDeps } from "./discovery/engine-dependencies";
import { createHash } from "node:crypto";
import type { JobFinderAiClient } from "@nestor/ai-providers";

export type { JobSearchEngine } from "./discovery/engine-contract";

export function createListingSearchEngine(
  deps: ListingSearchEngineDeps,
): JobSearchEngine {
  if (!deps.aiClient.chatWithTools)
    throw new Error("Search needs an available AI model.");
  const client = {
    chatWithTools: coalesceScreening(deps.aiClient.chatWithTools),
  };
  const modelContext = () => {
    const contextWindowTokens =
      deps.aiClient.getStatus("discovery").modelContextWindowTokens;
    return contextWindowTokens ? { contextWindowTokens } : {};
  };
  const onUsage = (usage: ModelTokenUsage, stage: string) =>
    console.info("[Job search AI]", JSON.stringify({ stage, ...usage }));
  const pages = createEnginePageReader(deps);
  const model = { client, modelContext, onUsage };
  return {
    collectSource: bindSourceCollection(deps, model, pages),
    screenCards: bindCardScreening(model, pages),
    readListings: bindListingReads(deps, model, pages),
    fitJobs: bindFitJudging(model),
    wakeBrowserQueue() {
      pages.browser.wake();
    },
  };
}

type Chat = NonNullable<JobFinderAiClient["chatWithTools"]>;

/** Identical concurrent questions in one search share a turn, not a remembered answer. */
export function coalesceScreening(chat: Chat): Chat {
  const searches = new WeakMap<AbortSignal, Map<string, ReturnType<Chat>>>();
  return (messages, tools, options) => {
    if (options?.reasoningTask !== "listing_screen" || !options.signal)
      return chat(messages, tools, options);
    options.signal.throwIfAborted();
    let pending = searches.get(options.signal);
    if (!pending) {
      pending = new Map();
      searches.set(options.signal, pending);
    }
    const key = createHash("sha256")
      .update(JSON.stringify([messages, tools, options]))
      .digest("hex");
    const existing = pending.get(key);
    if (existing)
      return existing.then((reply) => {
        // Provider usage belongs to the original turn, rather than each waiter.
        const shared = { ...reply };
        delete shared.usage;
        return shared;
      });
    const requests = pending;
    const request = chat(messages, tools, options).finally(() =>
      requests.delete(key),
    );
    requests.set(key, request);
    return request;
  };
}
