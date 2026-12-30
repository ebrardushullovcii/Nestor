import type { ProfileContext } from "../shared/profile-context";
import type {
  ImportResult,
  ImportRunState,
  ResumeImportWorkflowInput,
  ImportSource,
} from "./resume-import-workflow-types";
import { modelRolesFor } from "./resume-import-model-roles";
import { RESUME_IMPORT_CANCELLED_MESSAGE } from "./resume-import-branch-waits";
import {
  ResumeImportRunSchema,
  CandidateProfileSchema,
} from "@nestor/contracts";
import { NO_USABLE_RESUME_MESSAGE } from "./resume-import-workflow-errors";
import { RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE } from "./resume-import-text-reading";
import { uniqueStrings } from "../shared/shared";

export async function failImport(
  ctx: ProfileContext,
  state: ImportRunState,
  {
    input,
    source,
    expectedProfileRevision,
    result,
  }: {
    input: ResumeImportWorkflowInput;
    source: ImportSource;
    expectedProfileRevision: number;
    result: ImportResult;
  },
  error: unknown,
): Promise<void> {
  try {
    const { bundle, relevantImportWarnings } = source;
    let { run } = state;
    const stoppedRoles = modelRolesFor(run);
    if (input.signal?.aborted) {
      for (const role of ["text", "vision", "adjudication"] as const) {
        if (stoppedRoles[role].status === "running") {
          stoppedRoles[role] = {
            ...stoppedRoles[role],
            status: "failed",
            completedAt: new Date().toISOString(),
            errorMessage: RESUME_IMPORT_CANCELLED_MESSAGE,
          };
        }
      }
    }
    state.run = run = ResumeImportRunSchema.parse({
      ...run,
      modelRoles: stoppedRoles,
      status: "failed",
      failureKind: input.signal?.aborted
        ? "cancelled"
        : error instanceof Error && error.message === NO_USABLE_RESUME_MESSAGE
          ? "invalid_document"
          : error instanceof Error &&
              error.message === RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE
            ? "ai_unavailable"
            : null,
      completedAt: new Date().toISOString(),
      errorMessage:
        error instanceof Error
          ? error.message
          : "Resume import failed before candidate extraction could finish.",
    });

    await ctx.repository.replaceResumeImportRunArtifacts({
      run,
      documentBundles: [bundle],
      fieldCandidates: [],
    });

    if (run.errorMessage === NO_USABLE_RESUME_MESSAGE) {
      result.reject(error);
      return;
    }
    await ctx.repository.commitProfileUpdate(
      (current) =>
        CandidateProfileSchema.parse({
          ...current,
          baseResume: {
            ...current.baseResume,
            ...input.profile.baseResume,
            extractionStatus: bundle.fullText ? "failed" : "needs_text",
            lastAnalyzedAt: null,
            analysisWarnings: uniqueStrings([
              ...relevantImportWarnings,
              ...bundle.warnings,
              run.errorMessage ?? "Resume import failed.",
            ]),
          },
        }),
      { expectedRevision: expectedProfileRevision },
    );

    result.reject(error);
  } catch (persistenceError) {
    result.reject(persistenceError);
  }
}
