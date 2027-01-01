import type { JobSearchStatus } from "@nestor/contracts";
import {
  createProfileStore,
  createSearchSourcesStore,
  readPersistedJobSearchStatus,
  type JobStore,
} from "@nestor/db/job-store";
import type {
  JobCommandHandlers,
  JobSearchControl,
} from "./job-command-contracts";
import { stopPersistedRunningSearch } from "./stop-persisted-search";

type JobSearchCommandDeps = {
  store: JobStore;
  /** Builds or returns the search runner; without it searches cannot start. */
  search?: () => Promise<JobSearchControl>;
  /** The runner if it already exists, so status reads never start it. */
  currentSearch?: () => JobSearchControl | null;
  /** Called when Stop arrives while no runner is loaded yet (e.g. cold or booting resume). */
  onStopPendingSearch?: () => void;
  /** Resolved AI scorer model/provider metadata for cost preview disclosure. */
  readScorerRoute?: () =>
    | { model?: string | null; provider?: string | null }
    | Promise<{ model?: string | null; provider?: string | null }>;
};

type JobSearchCommandHandlers = Pick<
  JobCommandHandlers,
  | "list_jobs"
  | "count_jobs"
  | "fit_summary"
  | "prioritize_fit"
  | "get_job"
  | "stage_counts"
  | "move_jobs"
  | "undo_move"
  | "saved_jobs_by_url"
  | "start_search"
  | "retry_source"
  | "keep_reading"
  | "stop_search"
  | "retry_fit"
  | "fit_history"
  | "rescore_saved_preview"
  | "rescore_selected_preview"
  | "rescore_selected_jobs"
  | "rescore_saved_jobs"
  | "search_status"
  | "list_search_sources"
>;

export function createJobSearchCommandHandlers(
  deps: JobSearchCommandDeps,
): JobSearchCommandHandlers {
  const { store } = deps;
  const search = () => searchForJobCommand(deps);
  const current = () => deps.currentSearch?.() ?? null;
  const status = (): JobSearchStatus =>
    current()?.status() ?? readPersistedJobSearchStatus(store);
  const scorerRoute = async () =>
    deps.readScorerRoute
      ? Promise.resolve(deps.readScorerRoute()).catch(() => undefined)
      : undefined;
  let viewRequest = 0;
  return {
    list_jobs: (input) => store.listJobs(input),
    count_jobs: (input) => ({ total: store.countJobs(input) }),
    fit_summary: ({ minFit }) => {
      const eligibility = createProfileStore(store).read().workEligibility;
      return {
        ...store.fitSummary(minFit),
        workCountries: [
          ...eligibility.authorizedWorkCountries,
          ...(eligibility.limitedWorkPermissions ?? []).map(
            (permission) => permission.country,
          ),
        ],
      };
    },
    prioritize_fit: ({ ids }) => {
      const request = ++viewRequest;
      const runner = current();
      if (runner) runner.prioritizeFit?.(ids);
      else if (ids.length)
        void search()
          .then((ready) => {
            if (request === viewRequest) ready.prioritizeFit?.(ids);
          })
          .catch(() => undefined);
      return null;
    },
    get_job: ({ id }) => store.getJob(id),
    stage_counts: () => store.stageCounts(),
    move_jobs: (input) => {
      const result = store.moveJobs(input);
      // A job shown again after the search hid it has no fit yet.
      if (
        result.moved > 0 &&
        input.to !== "hidden" &&
        store.unscoredJobIds(1).length > 0
      ) {
        void search()
          .then((runner) => runner.scoreUnscored())
          .catch(() => undefined);
      }
      return result;
    },
    undo_move: ({ moveId }) => store.undoMove(moveId),
    saved_jobs_by_url: ({ urls }) =>
      Array.from(store.knownListingsByUrl(urls), ([url, { id }]) => ({
        url,
        id,
      })),
    start_search: async (settings) => {
      const runner = await search();
      await runner.start(settings);
      return runner.status();
    },
    retry_source: async ({ id }) => {
      const runner = await search();
      await runner.retrySource(id);
      return runner.status();
    },
    keep_reading: async ({ id }) => {
      const runner = await search();
      await runner.keepReading(id);
      return runner.status();
    },
    stop_search: () => {
      const active = current();
      if (active) {
        active.stop();
      } else {
        stopPersistedRunningSearch(store);
        deps.onStopPendingSearch?.();
      }
      return status();
    },
    retry_fit: async () => {
      const runner = await search();
      void runner.scoreUnscored(true).catch(() => undefined);
      return runner.status();
    },
    fit_history: ({ id }) => store.fitHistory(id),
    rescore_saved_preview: async ({ scope }) =>
      store.previewSavedJobsRescore(scope, await scorerRoute()),
    rescore_selected_preview: async (selection) =>
      store.previewSelectedFits(selection, await scorerRoute()),
    rescore_selected_jobs: async ({ ids }) => {
      // A cold search service can fail to start. Don't mark a rejected
      // request as queued. The transaction rechecks the IDs after startup.
      const active = current();
      if (!active && !store.hasSavedJobsToRescore("found", ids))
        return { queued: 0, status: status() };
      const runner = active ?? (await search());
      const queued = store.queueSelectedFits(ids);
      if (!queued.length) return { queued: 0, status: status() };
      void runner.scoreUnscored(true, queued).catch(() => undefined);
      return { queued: queued.length, status: runner.status() };
    },
    rescore_saved_jobs: async ({ scope }) => {
      const active = current();
      if (!active && !store.hasSavedJobsToRescore(scope))
        return { queued: 0, status: status() };
      const runner = active ?? (await search());
      const { queued, alreadyQueued } = store.queueSavedJobsRescore(scope);
      const total = queued + alreadyQueued;
      if (total === 0) {
        return { queued: 0, status: status() };
      }
      void runner.scoreUnscored(true).catch(() => undefined);
      return { queued: total, status: runner.status() };
    },
    search_status: () => status(),
    list_search_sources: (query) => createSearchSourcesStore(store).list(query),
  };
}

export function searchForJobCommand(
  deps: Pick<JobSearchCommandDeps, "search">,
) {
  return (
    deps.search?.() ??
    Promise.reject(new Error("Searching is not available here."))
  );
}
