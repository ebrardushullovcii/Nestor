import { reportSelfLimitHit } from "@nestor/core";
import { spawn } from "node:child_process";

import path from "node:path";

import {
  ResumeImportVisionArtifactSchema,
  ResumeParserWorkerResponseSchema,
  type ResumeDocumentFileKind,
  type ResumeImportVisionArtifact,
  type ResumeParserWorkerRequest,
  type ResumeParserWorkerResponse,
} from "@nestor/contracts";
import {
  type SidecarCommandCandidate,
  logBundledSidecarAvailability,
  sidecarAvailability,
  getBundledSidecarBinaryPath,
  getResumeParserSidecarScriptPath,
  resolveBundledScriptPathFromManifest,
  getSidecarCommandCandidates,
} from "./resume-document/sidecar-command";

function createSidecarFailureResponse(input: {
  request: ResumeParserWorkerRequest;
  message: string;
  warnings?: readonly string[];
}): ResumeParserWorkerResponse {
  return ResumeParserWorkerResponseSchema.parse({
    requestId: input.request.requestId,
    ok: false,
    primaryParserKind: null,
    parserKinds: [],
    route: null,
    parserManifest: {
      workerKind: "python_sidecar",
      workerVersion: null,
      manifestVersion: "019-python-sidecar-v1",
      runtimeLabel: null,
      availableCapabilities: [],
      executorVersions: {},
    },
    quality: {
      score: 0,
      textDensity: null,
      tokenCount: 0,
      lineCount: 0,
      blockCount: 0,
      columnLikelihood: null,
      readingOrderConfidence: null,
      nativeTextCoverage: null,
      ocrConfidence: null,
      imageCoverageRatio: null,
      invalidUnicodeRatio: null,
    },
    qualityWarnings: [],
    warnings: [...(input.warnings ?? [])],
    pages: [],
    blocks: [],
    fullText: null,
    errorMessage: input.message,
  });
}

function createVisionImageFailureResponse(input: {
  artifactId: string;
  runId: string;
  sourceResumeId: string;
  sourceFileKind: ResumeDocumentFileKind;
  message: string;
  warnings?: readonly string[];
}): {
  ok: false;
  artifact: ResumeImportVisionArtifact;
  warnings: string[];
  errorMessage: string;
} {
  const warnings = [...(input.warnings ?? [])];
  return {
    ok: false,
    artifact: ResumeImportVisionArtifactSchema.parse({
      id: input.artifactId,
      runId: input.runId,
      sourceResumeId: input.sourceResumeId,
      sourceFileKind: input.sourceFileKind,
      createdAt: new Date().toISOString(),
      retained: "temporary",
      pages: [],
      warnings,
    }),
    warnings,
    errorMessage: input.message,
  };
}

function isMissingCommandError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const code = "code" in error ? error.code : null;
  return code === "ENOENT";
}

function appendSidecarOutput(current: string, chunk: Buffer | string): string {
  return current + chunk.toString();
}

async function invokeSidecarCandidate<TResult>(input: {
  candidate: SidecarCommandCandidate;
  request: ResumeParserWorkerRequest | Record<string, unknown>;
  timeoutMs: number | undefined;
  parseOutput: (output: unknown) => TResult;
}): Promise<TResult> {
  return await new Promise<TResult>((resolve, reject) => {
    const child = spawn(input.candidate.command, input.candidate.args, {
      env: input.candidate.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (callback: () => void) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      callback();
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const progress = () => {
      clearTimeout(timer);
      if (input.timeoutMs !== undefined)
        timer = setTimeout(() => {
          reportSelfLimitHit({
            limit: "resume_parser_idle",
            kind: "idle",
            value: input.timeoutMs!,
            where: "desktop/runResumeDocumentSidecar",
          });
          child.kill();
          finish(() =>
            reject(
              new Error(
                `Python resume parser stopped reporting progress (${input.candidate.label}).`,
              ),
            ),
          );
        }, input.timeoutMs);
    };
    progress();

    child.once("error", (error) => {
      finish(() => reject(error));
    });

    child.stdout.on("data", (chunk: Buffer | string) => {
      progress();
      stdout = appendSidecarOutput(stdout, chunk);
    });

    child.stderr.on("data", (chunk: Buffer | string) => {
      progress();
      stderr = appendSidecarOutput(stderr, chunk);
    });

    child.once("close", (code) => {
      finish(() => {
        try {
          if (!stdout.trim()) {
            throw new Error(
              code === 0
                ? `Python resume parser sidecar returned no output (${input.candidate.label}).`
                : `Python resume parser sidecar exited with code ${code ?? "unknown"} (${input.candidate.label}). ${stderr.trim() || "No stderr output."}`,
            );
          }

          const parsed = JSON.parse(stdout) as unknown;
          resolve(input.parseOutput(parsed));
        } catch (error) {
          const details = stderr.trim();
          const message =
            error instanceof Error
              ? error.message
              : "Python resume parser sidecar returned invalid output.";

          reject(new Error(details ? `${message} ${details}` : message));
        }
      });
    });

    child.stdin.write(JSON.stringify(input.request));
    child.stdin.end();
  });
}

export type ResumeVisionImageSidecarResponse = {
  ok: boolean;
  artifact: ResumeImportVisionArtifact;
  warnings: string[];
  errorMessage: string | null;
};

function parseVisionImageSidecarResponse(
  value: unknown,
): ResumeVisionImageSidecarResponse {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    ok: record.ok === true,
    artifact: ResumeImportVisionArtifactSchema.parse(record.artifact),
    warnings: Array.isArray(record.warnings)
      ? record.warnings.flatMap((entry) =>
          typeof entry === "string" && entry.trim() ? [entry.trim()] : [],
        )
      : [],
    errorMessage:
      typeof record.errorMessage === "string" && record.errorMessage.trim()
        ? record.errorMessage.trim()
        : null,
  };
}

export async function runResumeParserSidecar(
  request: ResumeParserWorkerRequest,
  timeoutMs?: number,
): Promise<ResumeParserWorkerResponse> {
  if (!sidecarAvailability.logged) {
    sidecarAvailability.logged = true;
    logBundledSidecarAvailability();
  }

  const bundledBinaryPath = getBundledSidecarBinaryPath();
  let scriptPath: string | null = null;

  try {
    scriptPath = getResumeParserSidecarScriptPath();
  } catch (error) {
    if (!bundledBinaryPath) {
      return createSidecarFailureResponse({
        request,
        message:
          error instanceof Error
            ? error.message
            : "Python resume parser sidecar script is unavailable.",
        warnings: [
          "Python resume parser sidecar script could not be located, so desktop import will fall back to the embedded parser.",
        ],
      });
    }

    scriptPath = resolveBundledScriptPathFromManifest();
  }

  if (!scriptPath && !bundledBinaryPath) {
    return createSidecarFailureResponse({
      request,
      message: "Python resume parser sidecar script is unavailable.",
      warnings: [
        "Python resume parser sidecar script could not be located, so desktop import will fall back to the embedded parser.",
      ],
    });
  }

  const candidates = scriptPath
    ? getSidecarCommandCandidates(scriptPath)
    : bundledBinaryPath
      ? [
          {
            command: bundledBinaryPath,
            args: [],
            label: path.basename(bundledBinaryPath),
          },
        ]
      : [];
  let lastError: unknown = null;

  for (const candidate of candidates) {
    try {
      return await invokeSidecarCandidate({
        candidate,
        request,
        timeoutMs,
        parseOutput: (output) => ResumeParserWorkerResponseSchema.parse(output),
      });
    } catch (error) {
      lastError = error;

      if (isMissingCommandError(error)) {
        continue;
      }

      break;
    }
  }

  const fallbackMessage =
    lastError instanceof Error
      ? lastError.message
      : "Python resume parser sidecar could not be started.";

  return createSidecarFailureResponse({
    request,
    message: fallbackMessage,
    warnings: [
      "Python resume parser sidecar could not complete, so desktop import will fall back to the embedded parser.",
    ],
  });
}

export async function runResumeVisionImageSidecar(input: {
  filePath: string;
  fileKind: ResumeDocumentFileKind;
  artifactId: string;
  runId: string;
  sourceResumeId: string;
  retention?: "temporary" | "debug_retained" | "benchmark_retained";
  timeoutMs?: number;
}): Promise<ResumeVisionImageSidecarResponse> {
  if (!sidecarAvailability.logged) {
    sidecarAvailability.logged = true;
    logBundledSidecarAvailability();
  }

  const bundledBinaryPath = getBundledSidecarBinaryPath();
  let scriptPath: string | null = null;

  try {
    scriptPath = getResumeParserSidecarScriptPath();
  } catch (error) {
    if (!bundledBinaryPath) {
      return createVisionImageFailureResponse({
        artifactId: input.artifactId,
        runId: input.runId,
        sourceResumeId: input.sourceResumeId,
        sourceFileKind: input.fileKind,
        message:
          error instanceof Error
            ? error.message
            : "Python resume parser sidecar script is unavailable.",
        warnings: [
          "Local resume vision image generation could not start because the parser sidecar script was unavailable.",
        ],
      });
    }

    scriptPath = resolveBundledScriptPathFromManifest();
  }

  if (!scriptPath && !bundledBinaryPath) {
    return createVisionImageFailureResponse({
      artifactId: input.artifactId,
      runId: input.runId,
      sourceResumeId: input.sourceResumeId,
      sourceFileKind: input.fileKind,
      message: "Python resume parser sidecar script is unavailable.",
      warnings: [
        "Local resume vision image generation could not start because the parser sidecar script was unavailable.",
      ],
    });
  }

  const candidates = scriptPath
    ? getSidecarCommandCandidates(scriptPath)
    : bundledBinaryPath
      ? [
          {
            command: bundledBinaryPath,
            args: [],
            label: path.basename(bundledBinaryPath),
          },
        ]
      : [];
  const request = {
    operation: "render_vision_images",
    requestId: `resume_vision_images_${Date.now()}`,
    filePath: input.filePath,
    fileKind: input.fileKind,
    artifactId: input.artifactId,
    runId: input.runId,
    sourceResumeId: input.sourceResumeId,
    retention: input.retention ?? "temporary",
  };
  let lastError: unknown = null;

  for (const candidate of candidates) {
    try {
      const response = await invokeSidecarCandidate({
        candidate,
        request,
        timeoutMs: input.timeoutMs,
        parseOutput: parseVisionImageSidecarResponse,
      });
      return response;
    } catch (error) {
      lastError = error;

      if (isMissingCommandError(error)) {
        continue;
      }

      break;
    }
  }

  const fallbackMessage =
    lastError instanceof Error
      ? lastError.message
      : "Python resume parser sidecar could not render local resume page images.";

  return createVisionImageFailureResponse({
    artifactId: input.artifactId,
    runId: input.runId,
    sourceResumeId: input.sourceResumeId,
    sourceFileKind: input.fileKind,
    message: fallbackMessage,
    warnings: [
      "Local resume vision image generation failed; import can continue with text extraction only.",
    ],
  });
}
