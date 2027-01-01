import type { AiRoutingStage } from "@nestor/contracts";
import { AiProviderNotConfiguredError } from "./ai-provider-access-state";
import { getModelUsageContext } from "../model-requests/model-usage-scope";
import { createBrowserVisualAnalysisProviderFromEnvironment } from "../browser-observations/browser-observation-provider";
import { type BrowserVisualAnalysisProvider } from "../browser-observations/browser-observation-payload";
import { createJobFinderAiClientFromEnvironment } from "../openai-compatible";
import type { ChatWithToolsOptions, JobFinderAiClient } from "../shared";
import {
  buildEnvForResolvedAiRoute,
  type StageRoutedClientResolution,
} from "./route-env";

function classifyChatWithToolsStage(
  options: ChatWithToolsOptions | undefined,
): AiRoutingStage | null {
  switch (options?.reasoningTask) {
    case "search":
    case "listing_screen":
    case "page_read":
    case "listing_read":
      return "discovery";
    case "fit_batch":
      return "fit";
    case "resume_writer":
    case "resume_import":
    case "claim_check":
      return "writing";
    case "apply":
      return "apply";
    default:
      break;
  }
  const hint = (
    getModelUsageContext().purpose ??
    options?.conversationKey ??
    ""
  )
    .trim()
    .toLowerCase();
  if (!hint) return null;
  if (hint === "apply" || hint.startsWith("apply")) return "apply";
  if (hint === "fit_batch" || hint === "fit" || hint.startsWith("fit")) {
    return "fit";
  }
  if (
    hint === "resume_writer" ||
    hint === "resume_import" ||
    hint === "claim_check" ||
    hint.includes("resume")
  ) {
    return "writing";
  }
  if (
    hint === "search" ||
    hint === "listing_screen" ||
    hint === "page_read" ||
    hint.includes("extract") ||
    hint.includes("listing")
  ) {
    return "discovery";
  }
  if (hint === "assistant" || hint.startsWith("assistant") || hint === "chat") {
    return "assistant";
  }
  return null;
}

interface CachedBundle {
  fingerprint: string;
  primary: JobFinderAiClient;
  browserVisual: BrowserVisualAnalysisProvider;
  stages: Partial<Record<AiRoutingStage, JobFinderAiClient>>;
}

/**
 * Live-resolving Job Finder AI client that respects in-app provider and
 * per-stage routing changes immediately without restarting the desktop app.
 */
export function createDynamicStageRoutedJobFinderAiClient(
  resolve: () => StageRoutedClientResolution,
): JobFinderAiClient {
  let cached: CachedBundle | null = null;

  const current = (): CachedBundle => {
    const resolution = resolve();
    if (cached && cached.fingerprint === resolution.fingerprint) {
      return cached;
    }
    const primaryEnv = resolution.useLegacyEnvClient
      ? resolution.baseEnv
      : buildEnvForResolvedAiRoute(resolution.baseEnv, resolution.primary);
    const primary = createJobFinderAiClientFromEnvironment(primaryEnv);
    const browserVisual =
      createBrowserVisualAnalysisProviderFromEnvironment(primaryEnv);
    const stages: Partial<Record<AiRoutingStage, JobFinderAiClient>> = {};
    for (const stage of [
      "discovery",
      "fit",
      "writing",
      "apply",
      "assistant",
    ] as const) {
      const stageRoute = resolution.stages[stage];
      if (!stageRoute) continue;
      stages[stage] = createJobFinderAiClientFromEnvironment(
        buildEnvForResolvedAiRoute(resolution.baseEnv, stageRoute, stage),
      );
    }
    cached = {
      fingerprint: resolution.fingerprint,
      primary,
      browserVisual,
      stages,
    };
    return cached;
  };

  const clientFor = (stage?: AiRoutingStage | null): JobFinderAiClient => {
    const bundle = current();
    return (stage ? bundle.stages[stage] : undefined) ?? bundle.primary;
  };

  return {
    getStatus: (stage) => clientFor(stage).getStatus(),
    extractProfileFromResume: (input) =>
      clientFor("writing").extractProfileFromResume(input),
    extractResumeImportStage: (input) =>
      clientFor("writing").extractResumeImportStage(input),
    adjudicateResumeImportCandidates: (input) => {
      const target = clientFor("writing");
      return target.adjudicateResumeImportCandidates
        ? target.adjudicateResumeImportCandidates(input)
        : Promise.resolve({ candidates: [], notes: [], warnings: [] });
    },
    createResumeDraft: (input) => clientFor("writing").createResumeDraft(input),
    reviseResumeDraft: (input) => clientFor("writing").reviseResumeDraft(input),
    reviseCandidateProfile: (input) =>
      clientFor("assistant").reviseCandidateProfile(input),
    tailorResume: (input) => clientFor("writing").tailorResume(input),
    assessJobFit: (input) => clientFor("fit").assessJobFit(input),
    judgeJobFits: (input) => {
      const target = clientFor("fit");
      return target.judgeJobFits
        ? target.judgeJobFits(input)
        : Promise.resolve([]);
    },
    checkResumeClaims: (input) => {
      const target = clientFor("writing");
      return target.checkResumeClaims
        ? target.checkResumeClaims(input)
        : Promise.resolve([]);
    },
    extractJobsFromPage: (input) =>
      clientFor("discovery").extractJobsFromPage(input),
    analyzeBrowserVisualSnapshot: (input) => {
      const bundle = current();
      if (bundle.primary.analyzeBrowserVisualSnapshot) {
        return bundle.primary.analyzeBrowserVisualSnapshot(input);
      }
      return bundle.browserVisual.analyzeBrowserVisualSnapshot(input);
    },
    chatWithTools: (messages, tools, options) => {
      const stage = classifyChatWithToolsStage(options);
      const target = clientFor(stage);
      if (!target.chatWithTools) {
        if (target.getStatus().kind === "deterministic") {
          return Promise.reject(new AiProviderNotConfiguredError());
        }
        return Promise.reject(
          new Error("The active AI provider does not support tool calls."),
        );
      }
      return target.chatWithTools(messages, tools, options);
    },
  };
}
