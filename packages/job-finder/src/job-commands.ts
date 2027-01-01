import {
  JOB_COMMANDS,
  type JobCommandName,
  type JobCommandOutputs,
} from "@nestor/contracts";
import {
  createDailyRunStore,
  createJobSitesStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createProfileCommandHandlers } from "./profile/profile-commands";
import { createJobSearchCommandHandlers } from "./job-search/run/job-search-commands";
import type {
  JobCommandHandlers,
  JobSearchControl,
} from "./job-search/run/job-command-contracts";
import { createSourceOpeningHandlers } from "./job-sites/openings/source-opening-commands";
import { createJobSiteCommandHandlers } from "./job-sites/job-site-commands";
import type { SiteProfileService } from "./job-sites/site-profile-service";

export type { JobSearchControl } from "./job-search/run/job-command-contracts";
export { savePageJobs } from "./job-search/discovery/save-page-jobs";

export type RunJobCommand = <K extends JobCommandName>(
  name: K,
  input: unknown,
) => Promise<JobCommandOutputs[K]>;

class UnknownJobCommandError extends Error {
  constructor(name: string) {
    super(`There is no job command named ${name}.`);
  }
}

/**
 * Runs one job command after checking its input. The preload bridge and the
 * Assistant both call this, so a person and the chat can do the same things.
 * `search` is resolved on first use: the runner needs the browser and AI.
 */
export function createJobCommandRunner(deps: {
  store: JobStore;
  /** Builds or returns the search runner; without it searches cannot start. */
  search?: () => Promise<JobSearchControl>;
  siteProfiles?: () => Promise<
    Pick<SiteProfileService, "start" | "stop" | "open">
  >;
  /** The runner if it already exists, so status reads never start it. */
  currentSearch?: () => JobSearchControl | null;
  /** Called when Stop arrives while no runner is loaded yet (e.g. cold or booting resume). */
  onStopPendingSearch?: () => void;
  /** Resolved AI scorer model/provider metadata for cost preview disclosure. */
  readScorerRoute?: () =>
    | { model?: string | null; provider?: string | null }
    | Promise<{ model?: string | null; provider?: string | null }>;
}): RunJobCommand {
  const { store } = deps;
  const sites = createJobSitesStore(store);
  const siteProfiles = () =>
    deps.siteProfiles?.() ??
    Promise.reject(
      new Error("Open Job Finder to manage accounts on job sites."),
    );
  const handlers: JobCommandHandlers = {
    ...createProfileCommandHandlers(store),
    ...createJobSearchCommandHandlers(deps),
    ...createJobSiteCommandHandlers(store, sites, siteProfiles),
    ...createSourceOpeningHandlers(store, sites, deps),
    daily_run_report: (query) => createDailyRunStore(store).readReport(query),
  };

  return async (name, input) => {
    if (!Object.hasOwn(JOB_COMMANDS, name)) {
      throw new UnknownJobCommandError(String(name));
    }
    const parsed: unknown = JOB_COMMANDS[name].input.parse(input ?? {});
    const handler = handlers[name] as (value: unknown) => unknown;
    return (await handler(parsed)) as JobCommandOutputs[typeof name];
  };
}
