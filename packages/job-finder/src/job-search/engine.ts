import { type ModelTokenUsage } from "@nestor/contracts";
import { coalesceScreening } from "./discovery/coalesce-screening";
import { type JobSearchEngine } from "./discovery/engine-contract";
import { createEnginePageReader } from "./posting-reads/engine-page-reader";
import { bindCardScreening } from "./discovery/engine-screening";
import { bindSourceCollection } from "./inventory/engine-source-collection";
import { bindListingReads } from "./posting-reads/engine-listing-reads";
import { bindFitJudging } from "./fit-queue/engine-fit-judging";
import { type ListingSearchEngineDeps } from "./discovery/engine-dependencies";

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
