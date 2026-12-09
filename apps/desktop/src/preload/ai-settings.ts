import {
  AI_SETTINGS_CLEAR_KEY_CHANNEL,
  AI_SETTINGS_GET_CHANNEL,
  AI_SETTINGS_SAVE_KEY_CHANNEL,
  AI_SETTINGS_TEST_CONNECTION_CHANNEL,
  AI_SETTINGS_UPDATE_CHANNEL,
  AI_SITE_YIELD_METRICS_CHANNEL,
  AI_USAGE_SEARCH_CHANNEL,
  AI_USAGE_SUMMARY_CHANNEL,
  type AiProviderControlState,
  type AiUsageSearchQuery,
  type AiUsageSearchSummary,
  type AiUsageSummary,
  type AiUsageSummaryQuery,
  type ClearAiProviderApiKeyInput,
  type DesktopAiBridge,
  type JobSiteYieldMetricsQuery,
  type JobSiteYieldMetricsResponse,
  type SaveAiProviderApiKeyInput,
  type TestAiConnectionInput,
  type TestAiConnectionResult,
  type UpdateAiProviderSettingsInput,
} from "@nestor/contracts";

export function createAiBridge(ipc: {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
}): DesktopAiBridge {
  return {
    getState: () =>
      ipc.invoke(AI_SETTINGS_GET_CHANNEL) as Promise<AiProviderControlState>,
    updateSettings: (input: UpdateAiProviderSettingsInput) =>
      ipc.invoke(
        AI_SETTINGS_UPDATE_CHANNEL,
        input,
      ) as Promise<AiProviderControlState>,
    saveApiKey: (input: SaveAiProviderApiKeyInput) =>
      ipc.invoke(
        AI_SETTINGS_SAVE_KEY_CHANNEL,
        input,
      ) as Promise<AiProviderControlState>,
    clearApiKey: (input: ClearAiProviderApiKeyInput) =>
      ipc.invoke(
        AI_SETTINGS_CLEAR_KEY_CHANNEL,
        input,
      ) as Promise<AiProviderControlState>,
    testConnection: (input?: TestAiConnectionInput) =>
      ipc.invoke(
        AI_SETTINGS_TEST_CONNECTION_CHANNEL,
        input ?? {},
      ) as Promise<TestAiConnectionResult>,
    getUsageSummary: (input?: AiUsageSummaryQuery) =>
      ipc.invoke(
        AI_USAGE_SUMMARY_CHANNEL,
        input ?? {},
      ) as Promise<AiUsageSummary>,
    getSearchUsage: (input: AiUsageSearchQuery) =>
      ipc.invoke(
        AI_USAGE_SEARCH_CHANNEL,
        input,
      ) as Promise<AiUsageSearchSummary>,
    getSiteYieldMetrics: (input?: JobSiteYieldMetricsQuery) =>
      ipc.invoke(
        AI_SITE_YIELD_METRICS_CHANNEL,
        input ?? {},
      ) as Promise<JobSiteYieldMetricsResponse>,
  };
}
