import {
  type ResumeImportExtractionStage,
  ResumeImportStageUnreadError,
  ResumeImportStageExtractionResultSchema,
} from "@nestor/ai-providers";
import type {
  ResumeImportStageExtractionOutcome,
  ResumeImportMeasuredStageOutcome,
  ResumeImportWorkflowInput,
} from "../workflow/resume-import-workflow-types";
import {
  messageFromUnknownError,
  branchStatusForFailure,
} from "../workflow/resume-import-branch-waits";
import type {
  ResumeImportTextStageTiming,
  ResumeImportTextStage,
  ResumeDocumentBundle,
} from "@nestor/contracts";
import { RESUME_IMPORT_STAGES } from "../adjudication/resume-import-candidate-utils";
import type { ProfileContext } from "../../shared/profile-context";
import { readsWithoutModel } from "../adjudication/resume-import-candidate-preparation";
import { separateInlineSkillCategories } from "../field-evidence/resume-import-source-validation";

function resumeImportStageFailureOutcome(
  stage: ResumeImportExtractionStage,
  error: unknown,
): Extract<ResumeImportStageExtractionOutcome, { ok: false }> {
  const message = messageFromUnknownError(
    error,
    "The extraction provider rejected the stage without an error message.",
  );

  return {
    ok: false,
    stage,
    message,
    // A section the model could not read says so in its own words, for the
    // person; anything else keeps the technical note.
    diagnostic:
      error instanceof ResumeImportStageUnreadError
        ? message
        : `Resume import ${stage} stage failed; other text stages continued. ${message}`,
  };
}

export function toTextStageTiming(
  measured: ResumeImportMeasuredStageOutcome,
): ResumeImportTextStageTiming {
  const { outcome, durationMs } = measured;
  return {
    stage: outcome.stage,
    status: outcome.ok ? "completed" : branchStatusForFailure(outcome.message),
    providerKind: outcome.ok ? outcome.result.analysisProviderKind : null,
    providerLabel: outcome.ok ? outcome.result.analysisProviderLabel : null,
    durationMs,
    primaryProviderMs: outcome.ok
      ? (outcome.result.timing?.primaryProviderMs ?? null)
      : null,
    deterministicFallbackMs: outcome.ok
      ? (outcome.result.timing?.deterministicFallbackMs ?? null)
      : null,
    candidateCount: outcome.ok ? outcome.result.candidates.length : 0,
    fallbackKind: outcome.ok ? (outcome.result.fallback?.kind ?? null) : null,
    fallbackReason: outcome.ok
      ? (outcome.result.fallback?.reason ?? null)
      : null,
  };
}

export function mergeTextStageTimings(
  existing: readonly ResumeImportTextStageTiming[] | undefined,
  incoming: readonly ResumeImportTextStageTiming[],
): ResumeImportTextStageTiming[] {
  const byStage = new Map<ResumeImportTextStage, ResumeImportTextStageTiming>();
  for (const entry of existing ?? []) {
    byStage.set(entry.stage, entry);
  }
  for (const entry of incoming) {
    byStage.set(entry.stage, entry);
  }
  return RESUME_IMPORT_STAGES.flatMap((stage) => {
    const entry = byStage.get(stage);
    return entry ? [entry] : [];
  });
}

export async function runResumeImportStage(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
  bundle: ResumeDocumentBundle,
  stage: ResumeImportExtractionStage,
): Promise<ResumeImportMeasuredStageOutcome> {
  const started = performance.now();
  try {
    input.signal?.throwIfAborted();
    const rawResult = await ctx.aiClient.extractResumeImportStage({
      stage,
      existingProfile: input.profile,
      existingSearchPreferences: input.searchPreferences,
      documentBundle:
        stage === "background" && readsWithoutModel(ctx) && bundle.fullText
          ? {
              ...bundle,
              fullText: separateInlineSkillCategories(bundle.fullText),
            }
          : bundle,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const parsedResult =
      ResumeImportStageExtractionResultSchema.safeParse(rawResult);
    if (!parsedResult.success) {
      return {
        outcome: resumeImportStageFailureOutcome(stage, parsedResult.error),
        durationMs: Math.max(0, Math.round(performance.now() - started)),
      };
    }
    if (parsedResult.data.stage !== stage) {
      return {
        outcome: resumeImportStageFailureOutcome(
          stage,
          new Error(
            `The provider returned the ${parsedResult.data.stage} stage instead of ${stage}.`,
          ),
        ),
        durationMs: Math.max(0, Math.round(performance.now() - started)),
      };
    }
    return {
      outcome: {
        ok: true,
        stage,
        result: parsedResult.data,
      },
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    };
  } catch (error) {
    return {
      outcome: resumeImportStageFailureOutcome(stage, error),
      durationMs: Math.max(0, Math.round(performance.now() - started)),
    };
  }
}
