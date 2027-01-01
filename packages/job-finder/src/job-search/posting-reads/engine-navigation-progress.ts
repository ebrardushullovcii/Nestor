import { traceSafe } from "@nestor/core/run-trace";
import { type BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  SourceDebugPhaseEvidenceSchema,
  type SourceNavigationProgress,
  type JobPosting,
} from "@nestor/contracts";
import { type JobSearchEngine } from "../discovery/engine-contract";
import { toInventoryCards } from "../inventory/engine-inventory-cards";

type CollectionInput = Parameters<JobSearchEngine["collectSource"]>[0];
type AgentRequest = Parameters<
  NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>
>[1];

export function navigationResume(
  earlier: SourceNavigationProgress | null,
  startUrl: string,
) {
  const resumeUrl =
    earlier && /^https?:/iu.test(earlier.currentUrl)
      ? earlier.currentUrl
      : null;
  const remainingWork = remainingNavigationWork(earlier);
  const priorCoverage = earlier?.priorCoverage;
  // Matches the agent's fresh-entry prompt. Previous search evidence
  // does not mean this collection already accepted the pending URLs.
  const freshEntry =
    earlier?.priorCoverage &&
    !earlier.visitedUrls.length &&
    !earlier.collected &&
    !earlier.stepCount;
  const resumed = earlier && !freshEntry;
  const latest = initialNavigationProgress(earlier, startUrl, {
    resumeUrl,
    remainingWork,
    priorCoverage,
  });
  return { resumeUrl, remainingWork, priorCoverage, resumed, latest };
}

function initialNavigationProgress(
  earlier: SourceNavigationProgress | null,
  startUrl: string,
  {
    resumeUrl,
    remainingWork,
    priorCoverage,
  }: {
    resumeUrl: string | null;
    remainingWork: SourceNavigationProgress["remainingWork"];
    priorCoverage: SourceNavigationProgress["priorCoverage"];
  },
): Omit<SourceNavigationProgress, "savedAt"> {
  return {
    currentUrl: resumeUrl ?? startUrl,
    visitedUrls: earlier?.visitedUrls ?? [],
    collected: earlier?.collected ?? 0,
    stepCount: earlier?.stepCount ?? 0,
    ...(remainingWork ? { remainingWork } : {}),
    ...(earlier?.deferredWork ? { deferredWork: earlier.deferredWork } : {}),
    ...(priorCoverage ? { priorCoverage } : {}),
    ...(earlier?.unreadPages ? { unreadPages: earlier.unreadPages } : {}),
  };
}

export function resumeCheckpoint(
  earlier: SourceNavigationProgress,
  { remainingWork, priorCoverage }: ReturnType<typeof navigationResume>,
): NonNullable<AgentRequest["resumeCheckpoint"]> {
  return {
    revision: 0,
    savedAt: earlier.savedAt,
    currentUrl: earlier.currentUrl,
    lastStableUrl: earlier.currentUrl,
    stepCount: earlier.stepCount,
    collectedJobs: [],
    collectedEarlier: earlier.collected,
    visitedUrls: earlier.visitedUrls,
    remainingWork,
    deferredWork: earlier.deferredWork,
    priorCoverage: traceSafe(priorCoverage) as typeof priorCoverage,
    unreadPages: earlier.unreadPages,
    phaseEvidence: SourceDebugPhaseEvidenceSchema.parse({}),
  };
}

export function navigationPublisher(
  input: CollectionInput,
  earlier: SourceNavigationProgress | null,
  state: Pick<ReturnType<typeof navigationResume>, "latest">,
  activeOpeningsFallback: boolean,
) {
  const { target } = input;
  const progress = (update: Omit<SourceNavigationProgress, "savedAt">) =>
    input.navigation?.save(target.startingUrl, {
      ...update,
      savedAt: new Date().toISOString(),
    });
  const accepted = new Map<string, JobPosting>();
  const onCheckpoint: NonNullable<AgentRequest["onCheckpoint"]> = async (
    checkpoint,
  ) => {
    const changed = checkpoint.collectedJobs.filter(
      (job) => !job.searchRejection && accepted.get(job.canonicalUrl) !== job,
    );
    if (changed.length) {
      input.message(
        `Collected ${checkpoint.collectedJobs.length} listing cards; remaining batches are still being checked.`,
      );
      await input.onCards?.(
        toInventoryCards(target, changed, activeOpeningsFallback),
      );
      for (const job of changed) accepted.set(job.canonicalUrl, job);
    }
    // A later detail can recover a rejected card. Publish its
    // final decision with the inventory rather than leasing its URL here.
    const at = /^https?:/iu.test(checkpoint.currentUrl)
      ? checkpoint.currentUrl
      : checkpoint.lastStableUrl;
    state.latest = {
      ...state.latest,
      currentUrl: /^https?:/iu.test(at) ? at : state.latest.currentUrl,
      visitedUrls: checkpoint.visitedUrls.length
        ? checkpoint.visitedUrls
        : state.latest.visitedUrls,
      collected: (earlier?.collected ?? 0) + accepted.size,
      stepCount: checkpoint.stepCount,
      ...(checkpoint.remainingWork
        ? { remainingWork: checkpoint.remainingWork }
        : {}),
      ...(checkpoint.deferredWork
        ? { deferredWork: checkpoint.deferredWork }
        : {}),
      ...(checkpoint.unreadPages
        ? { unreadPages: checkpoint.unreadPages }
        : {}),
    };
    progress(state.latest);
  };

  return { onCheckpoint, progress };
}

function remainingNavigationWork(earlier: SourceNavigationProgress | null) {
  // A partial finish may have only a stopping report. Empty arrays
  // must not hide it on Keep reading or send the run back through a
  // standalone rendered read of the last page.
  return earlier?.remainingWork?.length ||
    earlier?.deferredWork?.length ||
    earlier?.unreadPages?.length
    ? earlier.remainingWork
    : (earlier?.outcome?.notes ?? earlier?.remainingWork);
}
