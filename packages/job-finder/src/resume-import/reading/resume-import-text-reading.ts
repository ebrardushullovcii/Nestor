import {
  RESUME_IMPORT_STAGES,
  toCandidate,
} from "../adjudication/resume-import-candidate-utils";
import type { ResumeImportExtractionStage } from "@nestor/ai-providers";
import type { ProfileContext } from "../../shared/profile-context";
import type {
  ResumeImportWorkflowInput,
  ImportDocument,
  ImportTiming,
  ResumeImportBranchResult,
  ResumeImportStageExtractionOutcome,
} from "../workflow/resume-import-workflow-types";
import {
  messageFromUnknownError,
  observePromise,
  getSharedMemoryWithoutBlockingCoreCompletion,
} from "../workflow/resume-import-branch-waits";
import { readsWithoutModel } from "../adjudication/resume-import-candidate-preparation";
import { extractLiteralCandidates } from "../field-evidence/resume-import-literal-extraction";
import {
  runResumeImportStage,
  toTextStageTiming,
} from "./resume-import-text-stages";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  describeWholeResumeImportFallback,
  describeResumeImportStageFallback,
} from "./resume-import-stage-fallback";

const CORE_RESUME_IMPORT_STAGES = RESUME_IMPORT_STAGES.filter(
  (stage): stage is Exclude<ResumeImportExtractionStage, "shared_memory"> =>
    stage !== "shared_memory",
);

export const RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE =
  "The AI connection failed, so your resume could not be read. Your file is saved. Try again when the connection is back, or continue manually.";

export function startTextBranch(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
  document: ImportDocument,
  timing: ImportTiming,
): Promise<ResumeImportBranchResult> {
  return readTextBranch(ctx, input, document, timing).catch(
    (error: unknown): ResumeImportBranchResult => ({
      ok: false,
      message: messageFromUnknownError(
        error,
        "Text resume import branch failed.",
      ),
    }),
  );
}

async function readTextBranch(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
  { runId, bundle, now }: ImportDocument,
  timing: ImportTiming,
): Promise<ResumeImportBranchResult> {
  const literalCandidates = readsWithoutModel(ctx)
    ? extractLiteralCandidates(runId, bundle, now)
    : [];
  // Start all four readers in parallel on the same immutable bundle, but
  // unblock the import as soon as the three core profile stages finish.
  // Optional `shared_memory` enrichment continues in the background when
  // it outlasts the core stages (and merges immediately if already done).
  const stagePromises = new Map(
    RESUME_IMPORT_STAGES.map((stage) => [
      stage,
      runResumeImportStage(ctx, input, bundle, stage),
    ]),
  );
  const observedSharedMemory = observePromise(
    stagePromises.get("shared_memory")!,
  );
  const coreMeasured = await Promise.all(
    CORE_RESUME_IMPORT_STAGES.map((stage) => stagePromises.get(stage)!),
  );
  const sharedMemorySnapshot =
    await getSharedMemoryWithoutBlockingCoreCompletion(observedSharedMemory);
  const settledMeasured = sharedMemorySnapshot.settled
    ? [...coreMeasured, sharedMemorySnapshot.value]
    : coreMeasured;
  const stageOutcomes = settledMeasured.map((entry) => entry.outcome);
  timing.textStageTimings = settledMeasured.map(toTextStageTiming);
  const successfulStages = stageOutcomes.filter(
    (
      outcome,
    ): outcome is Extract<ResumeImportStageExtractionOutcome, { ok: true }> =>
      outcome.ok,
  );
  const failedStages = stageOutcomes.filter(
    (
      outcome,
    ): outcome is Extract<ResumeImportStageExtractionOutcome, { ok: false }> =>
      !outcome.ok,
  );

  if (
    successfulStages.length === 0 ||
    (!readsWithoutModel(ctx) &&
      !successfulStages.some(({ stage }) => stage !== "shared_memory"))
  ) {
    return {
      ok: false,
      message: RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE,
    };
  }

  const stageCandidates = successfulStages.flatMap(({ stage, result }) => {
    const sourceKind = (() => {
      switch (stage) {
        case "identity_summary":
          return "model_identity_summary" as const;
        case "experience":
          return "model_experience" as const;
        case "background":
          return "model_background" as const;
        case "shared_memory":
          return "model_shared_memory" as const;
        default:
          return "reconciler" as const;
      }
    })();

    return result.candidates.map((candidate, index) =>
      toCandidate({
        documentBundle: bundle,
        runId,
        sourceKind,
        createdAt: now,
        draft: candidate,
        index,
      }),
    );
  });

  return {
    ok: true as const,
    literalCandidates,
    stageCandidates,
    deferredSharedMemoryPromise: sharedMemorySnapshot.settled
      ? null
      : observedSharedMemory.promise,
    providerKind:
      successfulStages.find(
        (entry) => entry.result.analysisProviderKind !== null,
      )?.result.analysisProviderKind ?? null,
    providerLabel:
      successfulStages.find((entry) => entry.result.analysisProviderLabel)
        ?.result.analysisProviderLabel ?? null,
    warnings: uniqueStrings([
      // A stage that fell back is not a failed stage, so it never
      // reaches `failedStages`. Reporting it here is the only thing that
      // stops a silent degradation from looking like a clean model run.
      ...getStageFallbackWarnings(successfulStages),
      ...failedStages.map((entry) => entry.diagnostic),
    ]),
  };
}

function getStageFallbackWarnings(
  successfulStages: Extract<ResumeImportStageExtractionOutcome, { ok: true }>[],
) {
  const fellBack = successfulStages.filter(({ result }) => result.fallback);
  const modelStageCount = CORE_RESUME_IMPORT_STAGES.length;
  const first = fellBack[0]?.result.fallback;
  if (first && fellBack.length >= modelStageCount) {
    return [
      describeWholeResumeImportFallback({
        kind: first.kind,
        reason: first.reason,
      }),
    ];
  }
  return fellBack.flatMap(({ stage, result }) =>
    result.fallback
      ? [
          describeResumeImportStageFallback({
            stage,
            kind: result.fallback.kind,
            reason: result.fallback.reason,
          }),
        ]
      : [],
  );
}
