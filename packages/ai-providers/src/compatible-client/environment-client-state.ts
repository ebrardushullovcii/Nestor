import type { AgentTaskExecutionReceiptSchema } from "@nestor/contracts";
import type {
  AgentCapableJobFinderAiClient,
  CreateResumeDraftInput,
  TailorResumeInput,
} from "../shared";
import type { createBrowserVisualAnalysisProviderFromEnvironment } from "../browser-observations/browser-observation-provider";

export type EnvironmentClientState = {
  browserVisualProvider: ReturnType<
    typeof createBrowserVisualAnalysisProviderFromEnvironment
  >;
  primaryClient: AgentCapableJobFinderAiClient;
  aggressiveClient: AgentCapableJobFinderAiClient;
  selectResumeGenerationClient: (
    input: CreateResumeDraftInput | TailorResumeInput,
  ) => AgentCapableJobFinderAiClient;
  createFallbackExecutionReceipt: (
    capability: string,
    stopReason: EnvironmentFallbackStopReason,
  ) => ReturnType<typeof AgentTaskExecutionReceiptSchema.parse>;
};

export type EnvironmentFallbackStopReason = "no_progress" | "permanent_failure";
