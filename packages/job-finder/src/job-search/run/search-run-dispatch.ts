import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
} from "@nestor/ai-providers";
import type { createHostQueue } from "@nestor/browser-runtime";
import { type JobDiscoveryTarget } from "@nestor/contracts";
import { abortable, errorMessage } from "../discovery/search-concurrency";
import type { createSearchPipeline } from "../pipeline";
import type { ActiveSearch } from "./search-run-state";
import type {
  FitAccessEffects,
  RunnerStores,
  RunSourceProgress,
  SearchExecution,
  SearchExecutionCounters,
  SearchProgressEffects,
  SearchSourceEnqueue,
  SourceDispatchEffects,
} from "./search-runner-context";
import { settledState, sourceWork, type SourceWork } from "./source-work";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

import type { createSearchBrowserPool } from "./search-run-browser-pool";
import type { createSourceCollector } from "./search-run-collection";
import type { InitialSourcePlans } from "./search-runner-context";

export function createBrowserSourceDispatch(
  browserPool: ReturnType<typeof createSearchBrowserPool>,
  signal: AbortSignal,
  progress: Pick<RunSourceProgress, "current" | "write">,
  effects: Pick<SourceDispatchEffects, "attemptFailed" | "markDone">,
) {
  const { current, write } = progress;
  const { attemptFailed, markDone } = effects;
  const browserTask = (
    source: SourceWork,
    work: (signal: AbortSignal) => Promise<void>,
    kind: "collect" | "read" = "collect",
  ) => {
    if (!current(source)) return;
    source.row.lane = "browser";
    if (
      !settledState(source.row.state) &&
      (kind === "collect" || source.collected)
    ) {
      source.row.phase = "browser";
      source.row.state = "waiting";
    }
    write(source);
    void browserPool
      .run(
        kind,
        new URL(source.target.startingUrl).hostname,
        signal,
        async () => {
          if (!current(source)) return;
          if (
            !settledState(source.row.state) &&
            (kind === "collect" || source.collected)
          ) {
            source.row.state = "searching";
            source.row.phase = "browser";
          }
          write(source);
          await abortable(work(signal), signal);
        },
      )
      .catch((error: unknown) => {
        if (!current(source)) return;
        attemptFailed(source, error);
        source.collected = true;
        markDone(source);
      });
  };

  return browserTask;
}

type DispatchEffects = Pick<
  SourceDispatchEffects,
  "attemptFailed" | "markDone" | "browserTask"
> &
  Pick<SearchProgressEffects, "update"> &
  Pick<FitAccessEffects, "parkRejectedRequest"> & {
    collect: ReturnType<typeof createSourceCollector>;
  };

export function createSourceEnqueue(
  input: {
    deps: JobSearchRunnerDeps;
    run: ActiveSearch;
    context: JobSearchContext;
    signal: AbortSignal;
    stores: Pick<RunnerStores, "resultRows" | "siteRows">;
  },
  state: {
    states: Map<string, SourceWork>;
    counters: Pick<SearchExecutionCounters, "enqueued">;
    pipeline: Pick<ReturnType<typeof createSearchPipeline>, "restore">;
    http: ReturnType<typeof createHostQueue>;
  },
  progress: Pick<RunSourceProgress, "current" | "write">,
  dispatch: DispatchEffects,
): SearchSourceEnqueue {
  const {
    deps,
    run,
    signal,
    stores: { resultRows },
  } = input;
  const { states, counters, pipeline, http } = state;
  const { write } = progress;
  const { update } = dispatch;
  const restoreSourcePlan = (
    source: SourceWork,
    target: JobDiscoveryTarget,
    full: boolean,
    initial?: InitialSourcePlans,
  ) => {
    if (!initial?.freshStart) {
      const previous = resultRows.get(run.record!.id, target.id);
      source.earlierFailure = resultRows.failure(run.record!.id, target.id);
      // A restart loads only pending sites into memory. Retrying a site
      // settled before the restart still replaces its original attempt.
      if (!initial) {
        if (previous) {
          update(run, { sourcesDone: -1 });
          // Retry refreshes the entry page but keeps unfinished detail work.
          // Only an edited address invalidates the listings themselves.
          if (previous.url !== target.startingUrl)
            resultRows.clearProgress(run.record!.id, target.id);
          else if (!full) resultRows.clearCollection(run.record!.id, target.id);
        } else update(run, { sourcesTotal: 1 });
      }
      // Keep saved-result counts when restarting an interrupted source; URL
      // identity in the job store keeps already saved postings out of reads.
      if (previous) {
        source.row.found = previous.found;
        source.row.added = previous.added;
        source.row.merged = previous.merged ?? 0;
        source.row.hidden = previous.hidden;
      }
      resultRows.clearRateLimitContinuation(run.record!.id, target.id);
      resultRows.plan(run.record!.id, target, full);
    }
  };
  const enqueue: SearchSourceEnqueue = (
    target,
    force,
    full = false,
    initial,
  ) => {
    if (signal.aborted) return;
    const before = states.get(target.id);
    if (before && !before.counted) return;
    counters.enqueued++;
    const source = sourceWork(target, full);

    restoreSourcePlan(source, target, full, initial);
    states.set(target.id, source);
    pipeline.restore(source, !initial);
    const previousNavigation = source.navigation?.read(target.startingUrl);
    if (previousNavigation?.outcome?.notes.length) {
      source.notes = previousNavigation.outcome.notes;
      source.notesRead = previousNavigation.collected > 0;
    }
    write(source);
    const numericSiteId = Number(target.id);
    const finishCheck = deps.onSourceCheck?.(
      numericSiteId,
      target.startingUrl,
      signal,
    );
    if (finishCheck) source.finishCheck = finishCheck;

    launchCollection(source, target, {
      numericSiteId,
      previousNavigation,
      initial,
    });
  };
  const launchCollection = createCollectionLauncher(
    input,
    http,
    progress,
    dispatch,
  );
  return enqueue;
}

export function planInitialSourceDispatch(
  deps: JobSearchRunnerDeps,
  run: ActiveSearch,
  selection: { targets: JobDiscoveryTarget[]; forced: SearchExecution },
  dispatch: { enqueue: SearchSourceEnqueue; flush: RunSourceProgress["flush"] },
) {
  const { targets, forced } = selection;
  const { enqueue, flush } = dispatch;
  // One transaction for the initial rows; no 900-site status array crosses IPC.
  deps.store.transaction(() => {
    const sitesById =
      targets.length > 1
        ? new Map(
            (
              deps.store
                .sql(
                  "SELECT id, lane, validated_instruction_id AS validatedInstructionId FROM job_sites",
                )
                .all() as {
                id: number;
                lane: string;
                validatedInstructionId: string | null;
              }[]
            ).map((row) => [row.id, row]),
          )
        : undefined;
    const initial = {
      freshStart: Boolean(forced.freshStart),
      ...(sitesById ? { sitesById } : {}),
    };
    for (const target of targets)
      enqueue(
        target,
        forced.ids.has(target.id),
        forced.fullIds?.has(target.id) ??
          (forced.full && forced.ids.has(target.id)),
        initial,
      );
    flush();
  });
  run.enqueue = (target, force, full) =>
    deps.store.transaction(() => enqueue(target, force, full));
}

type CollectionLauncherInput = {
  context: JobSearchContext;
  signal: AbortSignal;
  stores: Pick<RunnerStores, "siteRows">;
};
function createCollectionLauncher(
  input: CollectionLauncherInput,
  http: ReturnType<typeof createHostQueue>,
  progress: Pick<RunSourceProgress, "current" | "write">,
  dispatch: DispatchEffects,
) {
  const {
    context,
    signal,
    stores: { siteRows },
  } = input;
  const { current, write } = progress;
  const { attemptFailed, markDone, browserTask, parkRejectedRequest, collect } =
    dispatch;
  const launchCollection = (
    source: SourceWork,
    target: JobDiscoveryTarget,
    options: {
      numericSiteId: number;
      previousNavigation:
        | ReturnType<NonNullable<SourceWork["navigation"]>["read"]>
        | undefined;
      initial: InitialSourcePlans | undefined;
    },
  ) => {
    const { numericSiteId, previousNavigation, initial } = options;
    const persistedSite = Number.isInteger(numericSiteId)
      ? initial?.sitesById
        ? (initial.sitesById.get(numericSiteId) ?? null)
        : siteRows.get(numericSiteId)
      : null;
    const validatedInstructionId =
      target.validatedInstructionId ??
      persistedSite?.validatedInstructionId ??
      null;
    const validatedArtifact = validatedInstructionId
      ? context.sourceInstructionArtifacts.find(
          (artifact) =>
            artifact.targetId === target.id &&
            artifact.id === validatedInstructionId &&
            artifact.status === "validated",
        )
      : undefined;
    const hasValidatedBrowserInstruction =
      Boolean(validatedArtifact) &&
      validatedArtifact?.intelligence.collection.preferredMethod !== "api" &&
      validatedArtifact?.intelligence.provider?.apiAvailability !== "available";
    const startInBrowser =
      Boolean(previousNavigation) ||
      persistedSite?.lane === "browser" ||
      (persistedSite?.lane !== "http" && hasValidatedBrowserInstruction);
    if (startInBrowser) {
      browserTask(source, (browserSignal) =>
        collect(source, "browser", browserSignal),
      );
      return;
    }
    void http
      .run(new URL(target.startingUrl).hostname, signal, async () => {
        if (!current(source)) return;
        source.row.state = "searching";
        source.row.phase = "http";
        source.row.lane = "http";
        write(source);
        try {
          await collect(source, "http", signal);
        } catch (error) {
          if (!current(source)) return;
          if (getRejectedModelRequest(error)) {
            parkRejectedRequest();
            return;
          }
          if (getAiProviderAccessFailure(error)) throw error;
          source.notes = [
            `HTTP reading did not finish: ${errorMessage(error)}`,
            ...source.notes,
          ];
          browserTask(source, async (browserSignal) => {
            await collect(source, "browser", browserSignal);
          });
        }
      })
      .catch((error: unknown) => {
        if (current(source)) {
          source.collected = true;
          attemptFailed(source, error);
          markDone(source);
        }
      });
  };

  return launchCollection;
}
