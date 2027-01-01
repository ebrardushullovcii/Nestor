import {
  type BrowserVisualAnalysisInput,
  type BrowserVisualObservationSet,
  createDeterministicJobFinderAiClient,
  createBrowserVisualAnalysisProviderFromEnvironment,
  createDynamicResumeVisionProvider,
  createDynamicStageRoutedJobFinderAiClient,
  createDeterministicResumeVisionProvider,
} from "@nestor/ai-providers";
import { resolveDesktopAiRouting } from "../../ai-provider-control";
import { isDesktopTestApiEnabled, isEnabled } from "../test-api";

async function analyzeBrowserVisualSnapshotWithProvider(
  input: BrowserVisualAnalysisInput,
  provider: ReturnType<
    typeof createBrowserVisualAnalysisProviderFromEnvironment
  >,
): Promise<BrowserVisualObservationSet> {
  return provider.analyzeBrowserVisualSnapshot(input);
}

export function createDesktopJobFinderAiClient(
  env: NodeJS.ProcessEnv = process.env,
) {
  const desktopTestApiEnabled = isDesktopTestApiEnabled(env);
  const forceLiveAiDuringTestApi = isEnabled(env.NESTOR_TEST_API_USE_LIVE_AI);

  if (desktopTestApiEnabled && !forceLiveAiDuringTestApi) {
    return createDeterministicJobFinderAiClient(
      "Desktop test API forces deterministic AI runtime so scripted UI flows stay stable even when local model credentials exist.",
      { generationReason: "forced_deterministic" },
    );
  }

  const aiClient = createDynamicStageRoutedJobFinderAiClient(() =>
    resolveDesktopAiRouting(env),
  );

  if (aiClient.analyzeBrowserVisualSnapshot) {
    return aiClient;
  }

  const browserVisualProvider =
    createBrowserVisualAnalysisProviderFromEnvironment(env);

  return {
    ...aiClient,
    analyzeBrowserVisualSnapshot: (input: BrowserVisualAnalysisInput) =>
      analyzeBrowserVisualSnapshotWithProvider(input, browserVisualProvider),
  };
}

export function createDesktopResumeVisionProvider(
  env: NodeJS.ProcessEnv = process.env,
) {
  const desktopTestApiEnabled = isDesktopTestApiEnabled(env);
  const forceLiveAiDuringTestApi = isEnabled(env.NESTOR_TEST_API_USE_LIVE_AI);

  if (desktopTestApiEnabled && !forceLiveAiDuringTestApi) {
    return createDeterministicResumeVisionProvider(
      "Desktop test API forces deterministic resume vision runtime so scripted UI flows stay stable even when local vision credentials exist.",
    );
  }

  return createDynamicResumeVisionProvider(() => resolveDesktopAiRouting(env));
}
