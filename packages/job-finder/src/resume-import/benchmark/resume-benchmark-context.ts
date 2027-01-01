import type {
  ResumeVisionProvider,
  JobFinderAiClient,
} from "@nestor/ai-providers";
import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";
import type { ProfileContext } from "../../shared/profile-context";
import { createJobFinderRepository, openJobStore } from "@nestor/db/job-store";
import { createCatalogBrowserSessionRuntime } from "@nestor/browser-runtime";
import type { JobFinderDocumentManager } from "../../shared/workspace-service-contracts";

export function createBenchmarkVisionProvider(): ResumeVisionProvider {
  return {
    getStatus() {
      return {
        kind: "deterministic",
        role: "vision",
        ready: true,
        label: "Benchmark rendered-preview vision fallback",
        model: null,
        baseUrl: null,
        modelContextWindowTokens: null,
        reservedHeadroomTokens: null,
        requestTimeoutMs: null,
        detail:
          "Benchmark harness validates local vision artifact wiring without calling an external model.",
      };
    },
    extractResumeVision() {
      return Promise.resolve({
        analysisProviderKind: "deterministic",
        analysisProviderLabel: "Benchmark rendered-preview vision fallback",
        candidates: [],
        notes: [
          "Benchmark vision branch consumed local rendered resume page images.",
        ],
        warnings: [],
        primaryErrorMessage: null,
      });
    },
  };
}

export async function createBenchmarkContext(input: {
  aiClient: JobFinderAiClient;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  visionProvider?: ResumeVisionProvider;
}): Promise<ProfileContext> {
  const repository = createJobFinderRepository(openJobStore(":memory:"));
  await repository.saveProfileAndSearchPreferences(
    input.profile,
    input.searchPreferences,
  );
  const browserRuntime = createCatalogBrowserSessionRuntime({
    sessions: [],
    catalog: [],
  });
  const documentManager = {
    listResumeTemplates: () => [],
    renderResumePreview() {
      return Promise.reject(
        new Error("Resume preview is not available in the benchmark harness."),
      );
    },
    renderResumeArtifact(
      input: Parameters<JobFinderDocumentManager["renderResumeArtifact"]>[0],
    ) {
      void input;
      return Promise.reject(
        new Error(
          "Resume rendering is not available in the benchmark harness.",
        ),
      );
    },
  } satisfies JobFinderDocumentManager;

  return {
    aiClient: input.aiClient,
    ...(input.visionProvider ? { visionProvider: input.visionProvider } : {}),
    browserRuntime,
    documentManager,
    repository,
    activeSourceDebugExecutionIdRef: { current: null },
    activeSourceDebugAbortControllerRef: { current: null },
    activeSourceDebugPromiseRef: { current: null },
    activeResumeVisionRunIds: new Set<string>(),
    backgroundWork: new Set<Promise<unknown>>(),
    saveJobSiteMetadata: () =>
      Promise.reject(
        new Error("Source metadata is not used by resume import."),
      ),
    persistSourceDebugRun: () => Promise.resolve(undefined),
    openRunBrowserSession: () => Promise.resolve(undefined),
  };
}
