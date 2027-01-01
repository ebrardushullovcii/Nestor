import { type JobFinderAiClient } from "@nestor/ai-providers";
import { type BrowserSessionRuntime } from "@nestor/browser-runtime";
import { type ModelTokenUsage } from "@nestor/contracts";

export interface ListingSearchEngineDeps {
  browserRuntime: Pick<
    BrowserSessionRuntime,
    "readRenderedPage" | "runAgentDiscovery"
  >;
  aiClient: JobFinderAiClient;
  /** Browser pages a search reads at once, read live: the Speed setting. */
  browserPages?: () => number;
}

export interface SearchModel {
  client: Pick<JobFinderAiClient, "chatWithTools"> & {
    chatWithTools: NonNullable<JobFinderAiClient["chatWithTools"]>;
  };
  modelContext: () => { contextWindowTokens?: number };
  onUsage: (usage: ModelTokenUsage, stage: string) => void;
}
