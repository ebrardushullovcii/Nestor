import type { ProfileContext } from "../../shared/profile-context";
import type {
  ResumeImportWorkflowInput,
  ImportDocument,
  ResumeImportBranchResult,
  ResumeVisionBranchResolution,
  ResumeImportWorkflowResult,
} from "./resume-import-workflow-types";
import type {
  ResumeImportRun,
  ResumeImportFieldCandidate,
} from "@nestor/contracts";
import type { startVisionBranch } from "../reading/resume-import-vision-reading";
import type { ImportEditComparison } from "./resume-import-concurrent-edits";
import { scheduleDeferredSharedMemoryCompletion } from "./resume-import-deferred-shared-memory";
import { isDeferredVisionBranch } from "./resume-import-branch-waits";
import { scheduleDeferredVisionBranchCompletion } from "./resume-import-deferred-vision";

export function scheduleRemainingImportReads(
  ctx: ProfileContext,
  {
    input,
    source,
    run,
  }: {
    input: ResumeImportWorkflowInput;
    source: ImportDocument;
    run: ResumeImportRun;
  },
  reads: {
    textBranch: ResumeImportBranchResult;
    visionBranch: ResumeVisionBranchResolution;
    canRunVision: boolean;
    observedVisionBranch: ReturnType<typeof startVisionBranch>;
    provisionalCandidates: ResumeImportFieldCandidate[];
    visionTimeoutMs: number | null;
  },
  completion: {
    finalization: ResumeImportWorkflowResult;
    textStageEdits: ImportEditComparison | null;
    priorSourceCandidates: readonly ResumeImportFieldCandidate[];
  },
) {
  const { bundle, runId, now } = source;
  const {
    textBranch,
    visionBranch,
    canRunVision,
    observedVisionBranch,
    provisionalCandidates,
    visionTimeoutMs,
  } = reads;
  const { finalization, textStageEdits, priorSourceCandidates } = completion;

  if (textBranch.ok && textBranch.deferredSharedMemoryPromise) {
    void scheduleDeferredSharedMemoryCompletion({
      ctx,
      promise: textBranch.deferredSharedMemoryPromise,
      bundle,
      run,
      runId,
      now,
      baselineProfile: finalization.profile,
      baselineSearchPreferences: finalization.searchPreferences,
      priorSourceCandidates,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  if (isDeferredVisionBranch(visionBranch) && canRunVision) {
    void scheduleDeferredVisionBranchCompletion({
      ctx,
      promise: observedVisionBranch.promise,
      bundle,
      run,
      runId,
      now,
      baselineProfile: finalization.profile,
      baselineSearchPreferences: finalization.searchPreferences,
      textCandidates: provisionalCandidates.filter(
        (candidate) => candidate.sourceKind !== "vision_omni",
      ),
      textStageEdits,
      priorSourceCandidates,
      visionTimeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }
}
