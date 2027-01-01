import type {
  DiscoveryRunResult,
  JobSource,
  ApplyRawPageHands,
} from "@nestor/contracts";
import {
  createApplyPageHands,
  runJobSearchAgent,
  type PageApiReadResult,
} from "../browser-agent";
import type { AgentDiscoveryOptions } from "../../shared/runtime-types";
import type { JobPageExtractor } from "../runtime-options";
import {
  createJobPageExtractorBridge,
  createAgentChatWithToolsBridge,
  resolveAgentDiscoveryChatWithTools,
  createSitePageMechanics,
} from "./discovery-bridges";
import {
  buildAgentDiscoveryConfig,
  buildMissingJobExtractorDiscoveryResult,
  buildAgentDiscoveryResult,
  isAgentDiscoveryAbortError,
  buildAgentDiscoveryFailureResult,
} from "./discovery-results";

export type DiscoveryPageApiReadResult = PageApiReadResult;

/**
 * Shared agent-discovery invocation over host-supplied raw page hands.
 * Used by non-Playwright hosts (such as Companion) without adding a second
 * browser-runtime -> browser-agent import edge.
 */
export async function runAgentDiscoveryOnHands(input: {
  source: JobSource;
  options: AgentDiscoveryOptions;
  mechanics: ApplyRawPageHands;
  readRenderedDocument?: () => Promise<{ url: string; html: string }>;
  readPageApi?: (
    url: string,
    signal?: AbortSignal,
  ) => Promise<DiscoveryPageApiReadResult>;
  hasChallengeElement?: () => Promise<boolean>;
  readParkedTabTitle?: () => string | null;
}): Promise<DiscoveryRunResult> {
  const { source, options, mechanics } = input;
  const startedAt = new Date().toISOString();
  const aiClient = options.aiClient;
  const jobExtractor: JobPageExtractor | null =
    aiClient && typeof aiClient.extractJobsFromPage === "function"
      ? (extractionInput) => aiClient.extractJobsFromPage(extractionInput)
      : null;

  if (!jobExtractor) {
    return buildMissingJobExtractorDiscoveryResult(source, startedAt, options);
  }

  options.signal?.throwIfAborted();

  const chatWithTools = resolveAgentDiscoveryChatWithTools(
    aiClient?.chatWithTools
      ? (messages, tools, chatOptions) =>
          aiClient.chatWithTools!(messages, tools, chatOptions)
      : undefined,
  );
  const agentConfig = buildAgentDiscoveryConfig(source, options);
  const modelContextWindowTokens =
    typeof aiClient?.getStatus === "function"
      ? (aiClient.getStatus().modelContextWindowTokens ?? undefined)
      : undefined;

  try {
    const result = await runJobSearchAgent({
      modelContextWindowTokens,
      hands: createApplyPageHands(createSitePageMechanics(mechanics, options)),
      ...(input.readRenderedDocument
        ? { readRenderedDocument: input.readRenderedDocument }
        : {}),
      ...(input.readPageApi ? { readPageApi: input.readPageApi } : {}),
      ...(input.hasChallengeElement
        ? { hasChallengeElement: input.hasChallengeElement }
        : {}),
      config: agentConfig,
      llmClient: createAgentChatWithToolsBridge(chatWithTools),
      jobExtractor: createJobPageExtractorBridge(jobExtractor),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });

    return buildAgentDiscoveryResult({
      source,
      startedAt,
      agentOptions: options,
      result,
      parkedTabTitle: input.readParkedTabTitle?.() ?? null,
    });
  } catch (error) {
    if (isAgentDiscoveryAbortError(error, options.signal)) {
      throw error;
    }

    return buildAgentDiscoveryFailureResult({
      source,
      startedAt,
      agentOptions: options,
      error,
    });
  }
}
