import type { ProfileContext } from "../../shared/profile-context";
import type {
  ResumeImportWorkflowInput,
  ImportDocument,
  ImportTiming,
  ImportRunState,
  ResumeImportBranchResult,
  ResumeVisionBranchResolution,
} from "../workflow/resume-import-workflow-types";
import {
  type ResumeDocumentBundle,
  type ResumeImportFieldCandidate,
  ResumeImportRunSchema,
  type ResumeImportRun,
} from "@nestor/contracts";
import {
  promoteGroundedSharedMemoryCandidates,
  reconcileCandidates,
} from "../resume-import-reconciliation";
import {
  readsWithoutModel,
  ruleReaderFoundResumeDetails,
  modelReturnedValue,
} from "./resume-import-candidate-preparation";
import { extractLiteralCandidates } from "../field-evidence/resume-import-literal-extraction";
import { throwIfImportStopped } from "../workflow/resume-import-branch-waits";
import { RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE } from "../reading/resume-import-text-reading";
import { NO_USABLE_RESUME_MESSAGE } from "../workflow/resume-import-workflow-errors";
import { modelRolesFor } from "../field-evidence/resume-import-model-roles";
import type { maybeAdjudicateResumeImportCandidates } from "./resume-import-adjudication";
import { hasReviewableTextVisionConflict } from "./resume-import-adjudication";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import { summarizeCandidateWarnings } from "./resume-import-candidate-utils";

export function reconcileReadCandidates(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
  bundle: ResumeDocumentBundle,
  provisionalCandidates: ResumeImportFieldCandidate[],
) {
  return promoteGroundedSharedMemoryCandidates(
    reconcileCandidates(
      input.profile,
      input.searchPreferences,
      provisionalCandidates,
      { bundle, readByModel: !readsWithoutModel(ctx) },
    ),
  );
}

export function requireUsableResume(
  ctx: ProfileContext,
  {
    input,
    source,
    timing,
  }: {
    input: ResumeImportWorkflowInput;
    source: ImportDocument;
    timing: ImportTiming;
  },
  reconciledCandidates: ResumeImportFieldCandidate[],
) {
  const { bundle, runId, now } = source;
  const { textStageTimings } = timing;
  // Whether this file is a resume is the model's call (ADR 0079): it is
  // told to return no candidates for a document that is not one, and any
  // fact it does return stands, in any language and however sparse. Only
  // the offline rule reader, which cannot tell a resume from a shopping
  // list, needs its readings grounded in the text first.
  const usableResumeDetails = readsWithoutModel(ctx)
    ? ruleReaderFoundResumeDetails(
        [
          ...reconciledCandidates,
          ...extractLiteralCandidates(runId, bundle, now),
        ],
        bundle,
      )
    : reconciledCandidates.some(modelReturnedValue);
  throwIfImportStopped(input.signal);
  if (!usableResumeDetails) {
    throw new Error(
      textStageTimings.some((stage) => stage.status !== "completed")
        ? RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE
        : NO_USABLE_RESUME_MESSAGE,
    );
  }
}

export function markAdjudicationStarted(
  state: ImportRunState,
  reconciledCandidates: ResumeImportFieldCandidate[],
) {
  const { run } = state;
  const adjudicationStartedAt = new Date().toISOString();
  state.run = ResumeImportRunSchema.parse({
    ...run,
    status: "reconciling",
    modelRoles: {
      ...modelRolesFor(run),
      adjudication: {
        ...modelRolesFor(run).adjudication,
        status: hasReviewableTextVisionConflict(reconciledCandidates)
          ? "running"
          : "skipped",
        startedAt: hasReviewableTextVisionConflict(reconciledCandidates)
          ? adjudicationStartedAt
          : null,
      },
    },
  });
}

export function markAdjudicationSettled(
  state: ImportRunState,
  adjudicationResult: Awaited<
    ReturnType<typeof maybeAdjudicateResumeImportCandidates>
  >,
  reconciledCandidates: ResumeImportFieldCandidate[],
) {
  const { run } = state;
  state.run = ResumeImportRunSchema.parse({
    ...run,
    modelRoles: {
      ...modelRolesFor(run),
      adjudication: {
        ...modelRolesFor(run).adjudication,
        status: adjudicationResult.status,
        completedAt: new Date().toISOString(),
        providerKind: adjudicationResult.providerKind,
        providerLabel: adjudicationResult.providerLabel,
        warning: null,
        errorMessage: adjudicationResult.errorMessage,
        candidateCount: reconciledCandidates.filter(
          (candidate) => candidate.sourceKind === "adjudicator",
        ).length,
      },
    },
  });
}

export function collectAnalysisWarnings(
  run: ResumeImportRun,
  textBranch: ResumeImportBranchResult,
  visionBranch: ResumeVisionBranchResolution,
  reconciledCandidates: ResumeImportFieldCandidate[],
) {
  return uniqueStrings([
    ...run.warnings,
    ...(textBranch.ok ? textBranch.warnings : [textBranch.message]),
    ...(!visionBranch.ok && !("skipped" in visionBranch)
      ? [visionBranch.message]
      : []),
    ...summarizeCandidateWarnings(reconciledCandidates),
  ]);
}
