import type {
  ResumeImportFieldCandidate,
  CandidateProfile,
  JobSearchPreferences,
  ResumeDocumentBundle,
  ResumeImportBranchStatus,
  AiProviderKind,
} from "@nestor/contracts";
import type { ProfileContext } from "../../shared/profile-context";
import {
  throwIfImportStopped,
  waitForImport,
  branchStatusForFailure,
} from "../workflow/resume-import-branch-waits";
import { toCandidate } from "./resume-import-candidate-utils";

export function hasReviewableTextVisionConflict(
  candidates: readonly ResumeImportFieldCandidate[],
): boolean {
  return candidates.some(
    (candidate) =>
      candidate.resolution === "needs_review" &&
      (candidate.conflictChoices ?? []).some(
        (choice) => choice.sourceLabel === "Document text",
      ) &&
      (candidate.conflictChoices ?? []).some(
        (choice) => choice.sourceLabel === "Visual scan",
      ),
  );
}

export async function maybeAdjudicateResumeImportCandidates(
  ctx: ProfileContext,
  input: {
    signal: AbortSignal | undefined;
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
    bundle: ResumeDocumentBundle;
    runId: string;
    now: string;
    candidates: readonly ResumeImportFieldCandidate[];
  },
): Promise<{
  candidates: ResumeImportFieldCandidate[];
  status: ResumeImportBranchStatus;
  providerKind: AiProviderKind | null;
  providerLabel: string | null;
  errorMessage: string | null;
}> {
  throwIfImportStopped(input.signal);
  if (!hasReviewableTextVisionConflict(input.candidates)) {
    return {
      candidates: [...input.candidates],
      status: "skipped",
      providerKind: null,
      providerLabel: null,
      errorMessage: null,
    };
  }

  if (!ctx.aiClient.adjudicateResumeImportCandidates) {
    return {
      candidates: [...input.candidates],
      status: "skipped",
      providerKind: null,
      providerLabel: null,
      errorMessage: null,
    };
  }

  try {
    const result = await waitForImport(
      ctx.aiClient.adjudicateResumeImportCandidates({
        existingProfile: input.profile,
        existingSearchPreferences: input.searchPreferences,
        documentBundle: input.bundle,
        candidates: input.candidates,
        ...(input.signal ? { signal: input.signal } : {}),
      }),
      input.signal,
    );
    const adjudicatedCandidates = result.candidates.map((candidate, index) =>
      toCandidate({
        documentBundle: input.bundle,
        runId: input.runId,
        sourceKind: "adjudicator",
        createdAt: input.now,
        draft: candidate,
        index: 20_000 + index,
      }),
    );

    return {
      candidates: [...input.candidates, ...adjudicatedCandidates],
      status: "completed",
      providerKind: ctx.aiClient.getStatus("writing").kind,
      providerLabel: ctx.aiClient.getStatus("writing").label,
      errorMessage: null,
    };
  } catch (error) {
    throwIfImportStopped(input.signal);
    const message =
      error instanceof Error
        ? error.message
        : "Resume import adjudication failed.";
    return {
      candidates: [...input.candidates],
      status: branchStatusForFailure(message),
      providerKind: ctx.aiClient.getStatus("writing").kind,
      providerLabel: ctx.aiClient.getStatus("writing").label,
      errorMessage: message,
    };
  }
}
