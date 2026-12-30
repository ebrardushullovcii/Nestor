import { type ModelTokenUsage } from "@nestor/contracts";
import { coalesceScreening } from "./coalesce-screening";
import { type JobSearchEngine } from "./engine-contract";
import { createEnginePageReader } from "./engine-page-reader";
import { bindCardScreening } from "./engine-screening";
import { bindSourceCollection } from "./engine-source-collection";
import { bindListingReads } from "./engine-listing-reads";
import { bindFitJudging } from "./engine-fit-judging";
import { type ListingSearchEngineDeps } from "./engine-dependencies";

export type { JobSearchEngine } from "./engine-contract";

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
