import type {
  AgentMessage,
  ExtractJobsFromPageInput,
  ResumeClaimCheckInput,
} from "../shared";
import type { BrowserVisualAnalysisInput, Tool } from "@nestor/contracts";
import type { ChatWithToolsOptions } from "../shared";
import { logFallbackError } from "../resume-response/resume-draft-completion";
import type { EnvironmentClientState } from "./environment-client-state";

export function checkResumeClaimsViaEnvironment(
  state: EnvironmentClientState,
  input: ResumeClaimCheckInput,
) {
  const { aggressiveClient, primaryClient } = state;
  const claimClient =
    input.tailoringStrength === "aggressive" ? aggressiveClient : primaryClient;
  return claimClient.checkResumeClaims
    ? claimClient.checkResumeClaims(input)
    : Promise.resolve([]);
}

export async function extractJobsFromPageViaEnvironment(
  state: EnvironmentClientState,
  input: ExtractJobsFromPageInput,
) {
  const { primaryClient } = state;
  try {
    return await primaryClient.extractJobsFromPage(input);
  } catch (error) {
    if (input.signal?.aborted) {
      throw error;
    }
    // A failed read is reported to whoever asked, never passed off as a
    // page with no jobs on it.
    logFallbackError("extractJobsFromPage", error);
    throw error;
  }
}

export async function analyzeBrowserVisualSnapshotViaEnvironment(
  state: EnvironmentClientState,
  input: BrowserVisualAnalysisInput,
) {
  const { browserVisualProvider } = state;
  try {
    return await browserVisualProvider.analyzeBrowserVisualSnapshot(input);
  } catch (error) {
    logFallbackError("analyzeBrowserVisualSnapshot", error);
    throw error;
  }
}

export async function chatWithToolsViaEnvironment(
  state: EnvironmentClientState,
  messages: AgentMessage[],
  tools: Tool[],
  options?: ChatWithToolsOptions,
) {
  const { primaryClient } = state;
  try {
    return await primaryClient.chatWithTools(messages, tools, options);
  } catch (error) {
    logFallbackError("chatWithTools", error);
    throw error;
  }
}
