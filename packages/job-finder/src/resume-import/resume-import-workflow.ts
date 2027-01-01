import type { ProfileContext } from "../shared/profile-context";
import type {
  ResumeImportWorkflowInput,
  ResumeImportWorkflowResult,
  ImportTiming,
  ImportRunState,
} from "./workflow/resume-import-workflow-types";
import {
  readSupersededBaseResume,
  RESUME_IMPORT_SUPERSEDED_MESSAGE,
} from "./workflow/resume-import-finalization";
import { prepareImportSource, createParsingRun } from "./workflow/resume-import-source";
import { isUntouchedFreshStartProfile } from "./resume-import-reconciliation";
import {
  readResumeSourceHistory,
  findCompatibleResumeAnalysisCacheEntry,
} from "./reading/resume-analysis-cache";
import { replayCachedImport } from "./workflow/resume-import-cache-replay";
import { throwIfImportStopped } from "./workflow/resume-import-branch-waits";
import { replaceReadArtifacts } from "./reading/resume-import-read-artifacts";
import { readFreshResume } from "./reading/resume-import-fresh-reading";

export { applyResolvedResumeImportCandidatesToWorkspace } from "./applying/resume-import-apply";
export {
  countResumeImportCandidates,
  hasBlockingResumeImportCandidates,
  summarizeCandidateWarnings,
} from "./adjudication/resume-import-candidate-utils";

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

async function runResumeImportWorkflowInProcess(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
): Promise<ResumeImportWorkflowResult> {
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
      priorSourceCandidates,
    });
  }
  const state: ImportRunState = { run: createParsingRun(input, source) };
  throwIfImportStopped(input.signal);
  await replaceReadArtifacts(ctx, state, bundle, []);

  return readFreshResume(ctx, input, source, {
    state,
    timing,
    expectedProfileRevision,
    literalExtractionMs,
    workflowStartedAtMs,
    supersededBaseResume,
    priorSourceCandidates,
  });
}

export { NO_USABLE_RESUME_MESSAGE } from "./workflow/resume-import-workflow-errors";
export { describeResumeImportStageFallback } from "./reading/resume-import-stage-fallback";
