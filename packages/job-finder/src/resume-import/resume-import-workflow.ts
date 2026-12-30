import type { ProfileContext } from "../shared/profile-context";
import type {
  ImportResult,
  ResumeImportWorkflowInput,
  ResumeImportWorkflowResult,
  ImportTiming,
  ImportRunState,
} from "./resume-import-workflow-types";
import {
  readSupersededBaseResume,
  RESUME_IMPORT_SUPERSEDED_MESSAGE,
} from "./resume-import-finalization";
import { prepareImportSource, createParsingRun } from "./resume-import-source";
import { isUntouchedFreshStartProfile } from "./resume-import-reconciliation";
import {
  readResumeSourceHistory,
  findCompatibleResumeAnalysisCacheEntry,
} from "./resume-analysis-cache";
import { replayCachedImport } from "./resume-import-cache-replay";
import { throwIfImportStopped } from "./resume-import-branch-waits";
import { replaceReadArtifacts } from "./resume-import-read-artifacts";
import { readFreshResume } from "./resume-import-fresh-reading";

export { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
export {
  countResumeImportCandidates,
  hasBlockingResumeImportCandidates,
  summarizeCandidateWarnings,
} from "./resume-import-candidate-utils";

/**
 * Imports running in this process, per workspace repository. A run that is
 * still marked in progress while none is running here was cut off by the app
 * closing; recovery can then say so instead of reporting "importing" forever.
 */
const activeResumeImportCounts = new WeakMap<object, number>();

export function isResumeImportActiveInProcess(
  ctx: Pick<ProfileContext, "repository">,
): boolean {
  return (activeResumeImportCounts.get(ctx.repository) ?? 0) > 0;
}

export async function runResumeImportWorkflow(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
): Promise<ResumeImportWorkflowResult> {
  const key = ctx.repository;
  activeResumeImportCounts.set(
    key,
    (activeResumeImportCounts.get(key) ?? 0) + 1,
  );
  try {
    return await runResumeImportWorkflowInProcess(ctx, input);
  } finally {
    const remaining = (activeResumeImportCounts.get(key) ?? 1) - 1;
    if (remaining > 0) {
      activeResumeImportCounts.set(key, remaining);
    } else {
      activeResumeImportCounts.delete(key);
    }
  }
}

function runResumeImportWorkflowInProcess(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
): Promise<ResumeImportWorkflowResult> {
  // The public promise settles in the phase that produces the outcome.
  // Handing off between phases must not delay when the import is inactive.
  return new Promise((resolve, reject) => {
    void prepareResumeImport(ctx, input, { resolve, reject }).catch(reject);
  });
}

async function prepareResumeImport(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
  result: ImportResult,
): Promise<void> {
  try {
    const expectedProfileRevision = input.expectedProfileRevision;
    const workflowStartedAtMs = performance.now();
    const supersededBaseResume = await readSupersededBaseResume(
      ctx,
      expectedProfileRevision,
    );
    const literalExtractionMs = 0;
    const timing: ImportTiming = { textBranchMs: 0, textStageTimings: [] };
    const source = prepareImportSource(ctx, input);
    const { bundle, analysisCacheIdentity } = source;
    // A reset to the blank workspace can replay the original analysis. With
    // a populated profile keep its edits and carry forward only open reviews.
    const preserveEdits = !isUntouchedFreshStartProfile(input.profile);
    // A requested refresh still reads the source from scratch. Its null cache
    // identity disables reuse, while previous decisions remain relevant.
    const { cachedAnalysis, priorSourceCandidates } = preserveEdits
      ? await readResumeSourceHistory(ctx, {
          identity: analysisCacheIdentity,
          sourceSha256: input.profile.baseResume.sha256,
          currentSourceResumeId:
            input.trigger === "refresh"
              ? input.profile.baseResume.id
              : (supersededBaseResume?.id ?? null),
          expectedFullText: bundle.fullText ?? null,
          supersededWarning: RESUME_IMPORT_SUPERSEDED_MESSAGE,
        })
      : {
          cachedAnalysis: await findCompatibleResumeAnalysisCacheEntry(
            ctx,
            analysisCacheIdentity,
          ),
          priorSourceCandidates: [],
        };

    if (cachedAnalysis) {
      return replayCachedImport({
        ctx,
        input,
        source,
        expectedProfileRevision,
        workflowStartedAtMs,
        supersededBaseResume,
        preserveEdits,
        cachedAnalysis,
        result,
        priorSourceCandidates,
      });
    }
    const state: ImportRunState = { run: createParsingRun(input, source) };
    throwIfImportStopped(input.signal);
    await replaceReadArtifacts(ctx, state, bundle, []);

    return readFreshResume(ctx, input, source, {
      state,
      timing,
      result,
      expectedProfileRevision,
      literalExtractionMs,
      workflowStartedAtMs,
      supersededBaseResume,
      priorSourceCandidates,
    });
  } catch (error) {
    result.reject(error);
  }
}

export { NO_USABLE_RESUME_MESSAGE } from "./resume-import-workflow-errors";
export { describeResumeImportStageFallback } from "./resume-import-stage-fallback";
