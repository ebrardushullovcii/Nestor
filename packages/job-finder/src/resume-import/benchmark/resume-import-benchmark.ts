import {
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeDocumentBundle,
  type ResumeImportVisionArtifact,
  type ResumeImportBenchmarkCase,
  type ResumeImportBenchmarkRequest,
  type ResumeImportBenchmarkReport,
  ResumeImportBenchmarkRequestSchema,
  type ResumeImportBenchmarkCaseResult,
  ResumeImportBenchmarkReportSchema,
} from "@nestor/contracts";
import {
  type JobFinderAiClient,
  type ResumeVisionProvider,
  buildDeterministicResumeProfileExtraction,
  buildDeterministicResumeImportStageExtraction,
} from "@nestor/ai-providers";
import {
  createBenchmarkContext,
  createBenchmarkVisionProvider,
} from "./resume-benchmark-context";
import { runResumeImportWorkflow } from "../resume-import-workflow";
import {
  buildCaseResult,
  aggregateBenchmarkMetrics,
} from "./resume-benchmark-results";

type ResumeImportBenchmarkHarness = {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  documentBundle: ResumeDocumentBundle;
  aiClient: JobFinderAiClient | null;
  visionProvider?: ResumeVisionProvider | null;
  parseMethod: string;
  workerManifestVersion: string | null;
  visionArtifact?: ResumeImportVisionArtifact | null;
};

type ResumeImportBenchmarkHarnessFactory = (
  benchmarkCase: ResumeImportBenchmarkCase,
  request: ResumeImportBenchmarkRequest,
) => Promise<ResumeImportBenchmarkHarness>;

export function buildBenchmarkAiClient(
  useConfiguredAi: boolean,
): JobFinderAiClient {
  const providerLabel = useConfiguredAi
    ? "Configured benchmark provider"
    : "Deterministic benchmark provider";
  const providerKind = useConfiguredAi ? "openai_compatible" : "deterministic";

  return {
    getStatus() {
      return {
        kind: providerKind,
        role: "chat",
        ready: true,
        label: providerLabel,
        model: null,
        baseUrl: null,
        modelContextWindowTokens: null,
        reservedHeadroomTokens: null,
        requestTimeoutMs: null,
        detail: "Resume import benchmark harness",
      };
    },
    extractProfileFromResume(input) {
      return Promise.resolve(
        buildDeterministicResumeProfileExtraction(
          input,
          providerKind,
          providerLabel,
        ),
      );
    },
    extractResumeImportStage(input) {
      return Promise.resolve(
        buildDeterministicResumeImportStageExtraction(input, providerLabel),
      );
    },
    adjudicateResumeImportCandidates() {
      return Promise.resolve({
        candidates: [],
        notes: [
          "Benchmark import adjudication uses deterministic review-first handling.",
        ],
        warnings: [],
      });
    },
    createResumeDraft() {
      return Promise.reject(
        new Error(
          "Resume draft generation is not supported by the benchmark harness.",
        ),
      );
    },
    reviseResumeDraft() {
      return Promise.reject(
        new Error(
          "Resume draft revision is not supported by the benchmark harness.",
        ),
      );
    },
    reviseCandidateProfile() {
      return Promise.reject(
        new Error(
          "Profile copilot revision is not supported by the benchmark harness.",
        ),
      );
    },
    tailorResume() {
      return Promise.reject(
        new Error(
          "Resume tailoring is not supported by the benchmark harness.",
        ),
      );
    },
    assessJobFit() {
      return Promise.resolve(null);
    },
    extractJobsFromPage(input) {
      if (input.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      return Promise.resolve([]);
    },
  } satisfies JobFinderAiClient;
}

export async function runResumeImportBenchmark(input: {
  request: ResumeImportBenchmarkRequest;
  createHarness: ResumeImportBenchmarkHarnessFactory;
}): Promise<ResumeImportBenchmarkReport> {
  const request = ResumeImportBenchmarkRequestSchema.parse(input.request);
  const benchmarkCases = request.canaryOnly
    ? request.cases.filter((benchmarkCase) => benchmarkCase.canary)
    : request.cases;
  const results: ResumeImportBenchmarkCaseResult[] = [];
  const manifestVersions = new Set<string>();
  const providerKinds = new Set<string>();
  const providerLabels = new Set<string>();

  for (const benchmarkCase of benchmarkCases) {
    const harness = await input.createHarness(benchmarkCase, request);
    const aiClient =
      harness.aiClient ?? buildBenchmarkAiClient(request.useConfiguredAi);
    const ctx = await createBenchmarkContext({
      aiClient,
      profile: harness.profile,
      searchPreferences: harness.searchPreferences,
      ...(request.useVision && harness.visionArtifact
        ? {
            visionProvider:
              harness.visionProvider ?? createBenchmarkVisionProvider(),
          }
        : {}),
    });
    const expectedProfileRevision = (
      await ctx.repository.getProfileWithRevision()
    ).revision;
    const workflowResult = await runResumeImportWorkflow(ctx, {
      profile: harness.profile,
      searchPreferences: harness.searchPreferences,
      documentBundle: harness.documentBundle,
      trigger: "import",
      expectedProfileRevision,
      importWarnings: harness.documentBundle.warnings,
      ...(request.useVision && harness.visionArtifact
        ? { visionArtifact: harness.visionArtifact }
        : {}),
    });
    const providerStatus = aiClient.getStatus();

    if (harness.workerManifestVersion) {
      manifestVersions.add(harness.workerManifestVersion);
    }

    providerKinds.add(providerStatus.kind);
    providerLabels.add(providerStatus.label);

    results.push(
      buildCaseResult({
        benchmarkCase,
        parserStrategy: harness.parseMethod,
        profile: workflowResult.profile,
        searchPreferences: workflowResult.searchPreferences,
        candidates: workflowResult.candidates,
      }),
    );
  }

  const parserManifestVersions = [...manifestVersions].sort();
  const parserManifestVersion =
    parserManifestVersions.length === 0
      ? null
      : parserManifestVersions.length === 1
        ? (parserManifestVersions[0] ?? null)
        : `mixed:${parserManifestVersions.join(",")}`;

  return ResumeImportBenchmarkReportSchema.parse({
    benchmarkVersion: request.benchmarkVersion,
    generatedAt: new Date().toISOString(),
    parserManifestVersion,
    parserManifestVersions,
    analysisProviderKind:
      providerKinds.size === 1
        ? ([
            ...providerKinds,
          ][0] as ResumeImportBenchmarkReport["analysisProviderKind"])
        : null,
    analysisProviderLabel:
      providerLabels.size === 1 ? ([...providerLabels][0] ?? null) : null,
    cases: results,
    aggregate: aggregateBenchmarkMetrics(results),
    notes: request.useVision
      ? ["Vision branch enabled for benchmark run."]
      : [],
  });
}
