import type {
  ImportRunState,
  ResumeImportBranchResult,
  ResumeVisionBranchResolution,
  ImportDocument,
} from "../workflow/resume-import-workflow-types";
import type { prepareVisionReading } from "./resume-import-vision-reading";
import {
  modelRolesFor,
  branchStateFromVisionResolution,
} from "../field-evidence/resume-import-model-roles";
import {
  ResumeImportRunSchema,
  type ResumeDocumentBundle,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";
import { branchStatusForFailure } from "../workflow/resume-import-branch-waits";
import type { ProfileContext } from "../../shared/profile-context";
import { RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE } from "./resume-import-text-reading";
import { toCandidate } from "../adjudication/resume-import-candidate-utils";
import {
  promoteEducationScalarCandidates,
  withRuleReaderMarkers,
} from "../adjudication/resume-import-candidate-preparation";
import { normalizeSharedMemoryCandidates } from "../resume-import-reconciliation";

export function markReadersRunning(
  state: ImportRunState,
  vision: ReturnType<typeof prepareVisionReading>,
  textStartedAt: string,
) {
  const {
    canRunVision,
    visionProvider,
    visionTimeoutMs,
    visionStartedAt,
    visionSkipMessage,
  } = vision;
  const { run } = state;
  const modelRoles = modelRolesFor(run);
  state.run = ResumeImportRunSchema.parse({
    ...run,
    status: "extracting",
    modelRoles: {
      ...modelRoles,
      text: {
        ...modelRoles.text,
        status: "running",
        startedAt: textStartedAt,
      },
      vision: canRunVision
        ? {
            ...modelRoles.vision,
            status: "running",
            startedAt: visionStartedAt,
            timeoutMs: visionTimeoutMs,
            providerKind: visionProvider?.getStatus().kind ?? null,
            providerLabel: visionProvider?.getStatus().label ?? null,
          }
        : {
            ...modelRoles.vision,
            status: "skipped",
            warning: visionSkipMessage,
          },
    },
  });
}

export function markReadersSettled(
  state: ImportRunState,
  textBranch: ResumeImportBranchResult,
  visionBranch: ResumeVisionBranchResolution,
  visionTimeoutMs: number | null,
) {
  const { run } = state;
  state.run = ResumeImportRunSchema.parse({
    ...run,
    status: "extracting",
    analysisProviderKind: textBranch.ok ? textBranch.providerKind : null,
    analysisProviderLabel: textBranch.ok ? textBranch.providerLabel : null,
    visionProviderKind: visionBranch.ok
      ? visionBranch.result.analysisProviderKind
      : null,
    visionProviderLabel: visionBranch.ok
      ? visionBranch.result.analysisProviderLabel
      : null,
    modelRoles: {
      ...modelRolesFor(run),
      text: {
        ...modelRolesFor(run).text,
        status: textBranch.ok
          ? "completed"
          : branchStatusForFailure(textBranch.message),
        completedAt: new Date().toISOString(),
        providerKind: textBranch.ok ? textBranch.providerKind : null,
        providerLabel: textBranch.ok ? textBranch.providerLabel : null,
        warning: textBranch.ok ? (textBranch.warnings[0] ?? null) : null,
        errorMessage: textBranch.ok ? null : textBranch.message,
        candidateCount: textBranch.ok
          ? textBranch.literalCandidates.length +
            textBranch.stageCandidates.length
          : 0,
      },
      vision: branchStateFromVisionResolution({
        current: modelRolesFor(run).vision,
        visionBranch,
        visionTimeoutMs,
      }),
    },
  });
}

export function collectReadCandidates(
  ctx: ProfileContext,
  { bundle, runId, now }: ImportDocument,
  textBranch: ResumeImportBranchResult,
  visionBranch: ResumeVisionBranchResolution,
) {
  const visionBranchHasUsableCandidates =
    visionBranch.ok && visionBranch.result.candidates.length > 0;

  if (!textBranch.ok && !visionBranchHasUsableCandidates) {
    throw new Error(RESUME_IMPORT_AI_UNAVAILABLE_MESSAGE);
  }

  const visionCandidates = visionBranch.ok
    ? visionBranch.result.candidates.map((candidate, index) =>
        toCandidate({
          documentBundle: bundle,
          runId,
          sourceKind: "vision_omni",
          createdAt: now,
          draft: candidate,
          index: 10_000 + index,
        }),
      )
    : [];

  return promoteEducationScalarCandidates(
    normalizeSharedMemoryCandidates(
      withRuleReaderMarkers(ctx, bundle, [
        ...(textBranch.ok ? textBranch.literalCandidates : []),
        ...(textBranch.ok ? textBranch.stageCandidates : []),
        ...visionCandidates,
      ]),
    ),
  );
}

export function replaceReadArtifacts(
  ctx: ProfileContext,
  state: ImportRunState,
  bundle: ResumeDocumentBundle,
  fieldCandidates: ResumeImportFieldCandidate[],
) {
  return ctx.repository.replaceResumeImportRunArtifacts({
    run: state.run,
    documentBundles: [bundle],
    fieldCandidates,
  });
}
