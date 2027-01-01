import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createJobFinderAiClientFromEnvironment,
  createResumeVisionProviderFromEnvironment,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  ResumeImportBenchmarkCaseSchema,
  ResumeImportBenchmarkRequestSchema,
  JobSearchPreferencesSchema,
  createFreshStartCandidateProfile,
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeDocumentBundle,
  type ResumeImportBenchmarkCase,
  type ResumeImportBenchmarkReport,
  type ResumeImportBenchmarkRequest,
} from "@nestor/contracts";
import {
  buildBenchmarkAiClient,
  runResumeImportBenchmark,
} from "@nestor/job-finder";

import { extractResumeDocument } from "../../adapters/resume-document";
import { detectResumeDocumentFileKind } from "../../adapters/resume-document/worker";
import { generateResumeVisionImages } from "../../adapters/resume-vision-images";
import { defaultBenchmarkCases } from "./resume-import/resume-import-benchmark-cases";

function findRepoRoot(startDir: string): string | null {
  let currentDir = path.resolve(startDir);

  while (true) {
    if (existsSync(path.join(currentDir, "pnpm-workspace.yaml"))) {
      return currentDir;
    }

    const parentDir = path.dirname(currentDir);

    if (parentDir === currentDir) {
      return null;
    }

    currentDir = parentDir;
  }
}

function resolveRepoRoot(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = findRepoRoot(currentDir) ?? findRepoRoot(process.cwd());

  if (!repoRoot) {
    throw new Error(
      `Could not locate repo root from ${currentDir} or ${process.cwd()}.`,
    );
  }

  return repoRoot;
}

function resolveBenchmarkCases(
  request: ResumeImportBenchmarkRequest,
): ResumeImportBenchmarkCase[] {
  const cases =
    request.cases.length > 0 ? request.cases : defaultBenchmarkCases;
  return cases.map((benchmarkCase) =>
    ResumeImportBenchmarkCaseSchema.parse(benchmarkCase),
  );
}

function buildBenchmarkProfile(fileName: string): CandidateProfile {
  const profile = createFreshStartCandidateProfile();
  return {
    ...profile,
    baseResume: {
      ...profile.baseResume,
      id: `resume_benchmark_${Date.now()}`,
      fileName,
      uploadedAt: new Date().toISOString(),
    },
  };
}

function buildBenchmarkSearchPreferences(): JobSearchPreferences {
  return JobSearchPreferencesSchema.parse({
    workModes: [],
    minimumSalaryUsd: null,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
  });
}

function buildAiClient(
  request: ResumeImportBenchmarkRequest,
): JobFinderAiClient {
  if (request.useConfiguredAi) {
    return createJobFinderAiClientFromEnvironment(process.env);
  }

  return buildBenchmarkAiClient(false);
}

async function loadDocumentBundle(input: {
  benchmarkCase: ResumeImportBenchmarkCase;
  profile: CandidateProfile;
  useVision: boolean;
}): Promise<{
  documentBundle: ResumeDocumentBundle;
  parseMethod: string;
  workerManifestVersion: string | null;
  visionArtifact:
    | Awaited<ReturnType<typeof generateResumeVisionImages>>["artifact"]
    | null;
}> {
  const repoRoot = resolveRepoRoot();
  const resumePath = path.resolve(repoRoot, input.benchmarkCase.resumePath);
  await readFile(resumePath);
  const extracted = await extractResumeDocument(resumePath, {
    bundleId: `benchmark_bundle_${input.benchmarkCase.id}`,
    runId: `benchmark_run_${input.benchmarkCase.id}`,
    sourceResumeId: input.profile.baseResume.id,
  });
  const visionArtifact = input.useVision
    ? await generateResumeVisionImages({
        filePath: resumePath,
        fileKind: detectResumeDocumentFileKind(resumePath),
        runId: `benchmark_run_${input.benchmarkCase.id}`,
        sourceResumeId: input.profile.baseResume.id,
        artifactId: `benchmark_vision_artifact_${input.benchmarkCase.id}`,
        env: process.env,
      }).then((result) => result.artifact)
    : null;

  return {
    documentBundle: extracted.bundle,
    parseMethod: [
      extracted.bundle.parserManifest?.workerKind ?? "unknown_worker",
      extracted.bundle.primaryParserKind,
    ]
      .filter(Boolean)
      .join("+"),
    workerManifestVersion:
      extracted.bundle.parserManifest?.manifestVersion ?? null,
    visionArtifact,
  };
}

export async function runDesktopResumeImportBenchmark(
  input: Partial<ResumeImportBenchmarkRequest> = {},
): Promise<ResumeImportBenchmarkReport> {
  const parsedInput = ResumeImportBenchmarkRequestSchema.parse({
    ...input,
    cases: input.cases ?? [],
  });
  const request = ResumeImportBenchmarkRequestSchema.parse({
    ...parsedInput,
    cases: resolveBenchmarkCases(parsedInput),
  });

  return runResumeImportBenchmark({
    request,
    async createHarness(benchmarkCase, normalizedRequest) {
      const profile = buildBenchmarkProfile(
        path.basename(benchmarkCase.resumePath),
      );
      const searchPreferences = buildBenchmarkSearchPreferences();
      const {
        documentBundle,
        parseMethod,
        workerManifestVersion,
        visionArtifact,
      } = await loadDocumentBundle({
        benchmarkCase,
        profile,
        useVision: normalizedRequest.useVision,
      });

      return {
        profile: {
          ...profile,
          baseResume: {
            ...profile.baseResume,
            textContent: documentBundle.fullText,
            textUpdatedAt: documentBundle.fullText
              ? new Date().toISOString()
              : null,
            extractionStatus: documentBundle.fullText ? "ready" : "needs_text",
            storagePath: path.resolve(
              resolveRepoRoot(),
              benchmarkCase.resumePath,
            ),
          },
        },
        searchPreferences,
        documentBundle,
        aiClient: buildAiClient(normalizedRequest),
        visionProvider:
          normalizedRequest.useConfiguredAi && normalizedRequest.useVision
            ? createResumeVisionProviderFromEnvironment(process.env)
            : null,
        parseMethod,
        workerManifestVersion,
        ...(normalizedRequest.useVision ? { visionArtifact } : {}),
      };
    },
  });
}

export { defaultBenchmarkCases };
