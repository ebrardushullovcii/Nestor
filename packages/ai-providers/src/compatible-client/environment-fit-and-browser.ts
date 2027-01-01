import type {
  AgentMessage,
  AssessJobFitInput,
  ExtractJobsFromPageInput,
  JudgeJobFitsInput,
  ResumeClaimCheckInput,
} from "../shared";
import type { BrowserVisualAnalysisInput, Tool } from "@nestor/contracts";
import type { ChatWithToolsOptions } from "../shared";
import { logFallbackError } from "../resume-response/resume-draft-completion";
import type { ModelApiMode } from "../provider-routing/default-model-route";
import { isOpenCodeBaseUrl } from "../model-requests/model-request-identity";
import type { EnvironmentClientState } from "./environment-client-state";
import { FullFitEvidenceBudgetError } from "../request-compaction/model-payload-compaction";

/** Sampling support was verified on this route, not on arbitrary models. */
export function isStableFitRoute(route: {
  model: string;
  baseUrl: string;
  apiMode: ModelApiMode;
}): boolean {
  return (
    route.apiMode === "responses" &&
    route.model === "muse-spark-1.3-contributor" &&
    isOpenCodeBaseUrl(route.baseUrl)
  );
}

export async function assessJobFitViaEnvironment(
  state: EnvironmentClientState,
  input: AssessJobFitInput,
) {
  const { primaryClient } = state;
  try {
    return await primaryClient.assessJobFit(input);
  } catch (error) {
    if (input.signal?.aborted || error instanceof FullFitEvidenceBudgetError) {
      throw error;
    }
    // No verdict stands in: the job stays as it was and says so.
    logFallbackError("assessJobFit", error);
    return null;
  }
}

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

export async function judgeJobFitsViaEnvironment(
  state: EnvironmentClientState,
  input: JudgeJobFitsInput,
) {
  const { primaryClient } = state;
  if (!primaryClient.judgeJobFits) {
    return [];
  }
  try {
    return await primaryClient.judgeJobFits(input);
  } catch (error) {
    if (input.signal?.aborted) {
      throw error;
    }
    // No rule-made verdict stands in: the jobs stay unjudged and the
    // next pass asks again.
    logFallbackError("judgeJobFits", error);
    return [];
  }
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
