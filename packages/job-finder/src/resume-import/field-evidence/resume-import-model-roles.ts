import type {
  ResumeImportModelRoleState,
  ResumeImportRun,
} from "@nestor/contracts";
import type { ResumeVisionBranchResolution } from "../workflow/resume-import-workflow-types";
import {
  branchStatusForFailure,
  isDeferredVisionBranch,
} from "../workflow/resume-import-branch-waits";

export function branchStateFromVisionResolution(input: {
  current: ResumeImportModelRoleState["vision"];
  visionBranch: ResumeVisionBranchResolution;
  visionTimeoutMs: number | null;
}) {
  const { current, visionBranch, visionTimeoutMs } = input;

  if (visionBranch.ok) {
    return {
      ...current,
      status: visionBranch.result.primaryErrorMessage
        ? branchStatusForFailure(visionBranch.result.primaryErrorMessage)
        : ("completed" as const),
      completedAt: new Date().toISOString(),
      providerKind: visionBranch.result.analysisProviderKind,
      providerLabel: visionBranch.result.analysisProviderLabel,
      timeoutMs: visionTimeoutMs,
      warning: null,
      errorMessage: visionBranch.result.primaryErrorMessage,
      candidateCount: visionBranch.result.candidates.length,
    };
  }

  if (isDeferredVisionBranch(visionBranch)) {
    return {
      ...current,
      status: "running" as const,
      completedAt: null,
      providerKind: current.providerKind,
      providerLabel: current.providerLabel,
      timeoutMs: visionTimeoutMs,
      warning: visionBranch.message,
      errorMessage: null,
      candidateCount: 0,
    };
  }

  return {
    ...current,
    status:
      "skipped" in visionBranch
        ? ("skipped" as const)
        : branchStatusForFailure(visionBranch.message),
    completedAt: new Date().toISOString(),
    providerKind: null,
    providerLabel: null,
    timeoutMs: visionTimeoutMs,
    warning: visionBranch.message,
    errorMessage: "skipped" in visionBranch ? null : visionBranch.message,
    candidateCount: 0,
  };
}

export function modelRolesFor(
  run: ResumeImportRun,
): ResumeImportModelRoleState {
  return (
    run.modelRoles ?? {
      text: {
        status: "not_started",
        startedAt: null,
        completedAt: null,
        providerKind: null,
        providerLabel: null,
        warning: null,
        errorMessage: null,
        timeoutMs: null,
        candidateCount: 0,
      },
      vision: {
        status: "not_started",
        startedAt: null,
        completedAt: null,
        providerKind: null,
        providerLabel: null,
        warning: null,
        errorMessage: null,
        timeoutMs: null,
        candidateCount: 0,
      },
      adjudication: {
        status: "not_started",
        startedAt: null,
        completedAt: null,
        providerKind: null,
        providerLabel: null,
        warning: null,
        errorMessage: null,
        timeoutMs: null,
        candidateCount: 0,
      },
    }
  );
}
