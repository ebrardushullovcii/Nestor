import {
  AI_SETTINGS_CLEAR_KEY_CHANNEL,
  AI_SETTINGS_GET_CHANNEL,
  AI_SETTINGS_SAVE_KEY_CHANNEL,
  AI_SETTINGS_TEST_CONNECTION_CHANNEL,
  AI_SETTINGS_UPDATE_CHANNEL,
  AI_SITE_YIELD_METRICS_CHANNEL,
  AI_USAGE_SEARCH_CHANNEL,
  AI_USAGE_SUMMARY_CHANNEL,
  AiUsageSearchQuerySchema,
  AiUsageSummaryQuerySchema,
  ClearAiProviderApiKeyInputSchema,
  JobSiteYieldMetricsQuerySchema,
  SaveAiProviderApiKeyInputSchema,
  TestAiConnectionInputSchema,
  UpdateAiProviderSettingsInputSchema,
} from "@nestor/contracts";
import { createAiUsageStore } from "@nestor/db/job-store";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { getJobStore } from "../services/job-store";

const loadAiProviderControl = () => import("../services/ai-provider-control");

function fromMainFrame(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame === event.sender.mainFrame;
}

/** Registers Settings > AI provider/routing, key vault, usage ledger, and site yield IPC handlers. */
export function registerAiSettingsRoutes(ipcMain: IpcMain): void {
  ipcMain.handle(AI_SETTINGS_GET_CHANNEL, async (event) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const { getAiProviderControlState } = await loadAiProviderControl();
    return getAiProviderControlState();
  });

  ipcMain.handle(AI_SETTINGS_UPDATE_CHANNEL, async (event, input: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const { updateAiProviderSettings } = await loadAiProviderControl();
    return updateAiProviderSettings(
      UpdateAiProviderSettingsInputSchema.parse(input ?? {}),
    );
  });

  ipcMain.handle(AI_SETTINGS_SAVE_KEY_CHANNEL, async (event, input: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    // Never let a Zod error echo a raw API key back in a stack/message.
    const parsed = SaveAiProviderApiKeyInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new Error("Enter a valid provider and API key.");
    }
    const { saveAiProviderApiKey } = await loadAiProviderControl();
    return saveAiProviderApiKey(parsed.data);
  });

  ipcMain.handle(AI_SETTINGS_CLEAR_KEY_CHANNEL, async (event, input: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const { clearAiProviderApiKey } = await loadAiProviderControl();
    return clearAiProviderApiKey(
      ClearAiProviderApiKeyInputSchema.parse(input ?? {}),
    );
  });

  ipcMain.handle(
    AI_SETTINGS_TEST_CONNECTION_CHANNEL,
    async (event, input: unknown) => {
      if (!fromMainFrame(event)) throw new Error("Not allowed.");
      const parsed = TestAiConnectionInputSchema.safeParse(input ?? {});
      if (!parsed.success) {
        throw new Error("Invalid connection check settings.");
      }
      const { testDesktopAiConnection } = await loadAiProviderControl();
      return testDesktopAiConnection(parsed.data);
    },
  );

  ipcMain.handle(AI_USAGE_SUMMARY_CHANNEL, (event, input: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const query = AiUsageSummaryQuerySchema.parse(input ?? {});
    return createAiUsageStore(getJobStore()).summary(query);
  });

  ipcMain.handle(AI_USAGE_SEARCH_CHANNEL, (event, input: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const query = AiUsageSearchQuerySchema.parse(input ?? {});
    return createAiUsageStore(getJobStore()).bySearchId(query.searchId);
  });

  ipcMain.handle(AI_SITE_YIELD_METRICS_CHANNEL, (event, input: unknown) => {
    if (!fromMainFrame(event)) throw new Error("Not allowed.");
    const query = JobSiteYieldMetricsQuerySchema.parse(input ?? {});
    return createAiUsageStore(getJobStore()).siteYieldMetrics(query);
  });
}
