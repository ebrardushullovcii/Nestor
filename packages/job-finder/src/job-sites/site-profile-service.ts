import type { JobSiteProfileState } from "@nestor/contracts";
import { createJobSitesStore } from "@nestor/db/job-store";
import {
  runSiteProfileSetup,
  type Setup,
  type SiteProfileSetupDeps,
  type SiteProfileTasks,
} from "./site-profile-setup";

function buildRunningState(
  prior: JobSiteProfileState | null | undefined,
  startedAt: string,
): JobSiteProfileState {
  return {
    status: "running",
    startedAt: startedAt,
    reportedAt: prior?.reportedAt ?? null,
    ...(prior?.intendedEmail !== undefined
      ? { intendedEmail: prior.intendedEmail }
      : {}),
    ...(prior?.reportedDuring ? { reportedDuring: prior.reportedDuring } : {}),
    reviewedAt: prior?.reviewedAt ?? null,
    creationReportedAt: prior?.creationReportedAt ?? null,
    originalFileName: prior?.originalFileName ?? null,
    report: prior?.report ?? null,
    error: null,
  };
}

/** Account work has its own lifetime. It shares the browser and the person's
 * facts with Apply without creating a job, an application or a send attempt. */
export function createSiteProfileService(deps: SiteProfileSetupDeps) {
  const sites = createJobSitesStore(deps.store);
  const tasks: SiteProfileTasks = { active: new Map(), parked: new Map() };
  const { active, parked } = tasks;
  const runContext = { sites, ...tasks };
  let closing = false;

  function stop(id: number) {
    const task = active.get(id);
    if (!task) return false;
    active.delete(id);
    task.controller.abort();
    task.resolveTab(null);
    const current = sites.get(id);
    if (
      task.url === current?.url &&
      current.siteProfile?.status === "running" &&
      current.siteProfile.startedAt === task.startedAt
    )
      sites.setSiteProfile(id, task.url, {
        ...current.siteProfile,
        status: "stopped",
      });
    return true;
  }
  const unsubscribe = deps.store.onChange(({ cause }) => {
    if (cause !== "sites") return;
    for (const [id, task] of active) {
      const site = sites.get(id);
      if (
        site?.url !== task.url ||
        site.siteProfile?.startedAt !== task.startedAt ||
        site.siteProfile.status === "stopped"
      )
        stop(id);
    }
    for (const [id, tab] of parked) {
      const site = sites.get(id);
      if (
        site?.url !== tab.url ||
        site.siteProfile?.reportedAt !== tab.reportedAt
      )
        parked.delete(id);
    }
  });

  return {
    start(id: number): JobSiteProfileState {
      if (closing) throw new Error("Job Finder is closing.");
      const site = sites.get(id);
      if (!site) throw new Error("That job site is no longer saved.");
      const prior = site.siteProfile;
      if (active.has(id) && prior?.status === "running") return prior;
      let resolveTab!: Setup["resolveTab"];
      const tab = new Promise<string | null>((resolve) => {
        resolveTab = resolve;
      });
      const task: Setup = {
        url: site.url,
        controller: new AbortController(),
        startedAt: new Date().toISOString(),
        tab,
        resolveTab,
      };
      const state = buildRunningState(prior, task.startedAt);
      if (!sites.setSiteProfile(id, site.url, state))
        throw new Error("That job site has changed.");
      active.set(id, task);
      void runSiteProfileSetup(site, task, deps, runContext);
      return state;
    },
    stop,
    async open(id: number) {
      if (closing) return false;
      const site = sites.get(id);
      if (!site) throw new Error("That job site is no longer saved.");
      const task = active.get(id);
      // A Watch click can arrive while the native host is still claiming the
      // tab. Wait for that claim or cancellation instead of showing another tab.
      const tabId = task ? await task.tab : parked.get(id)?.tabId;
      if (task && (!tabId || active.get(id) !== task)) return false;
      if (!task) {
        deps.onExplicitUserStart?.();
        await deps.waitForBrowserReady?.();
      }
      const current = sites.get(id);
      if (closing || current?.url !== site.url)
        throw new Error("That job site has changed.");
      await deps.browser.openSession("target_site", {
        purpose: "manual",
        tabId: tabId ?? null,
        targetUrl: task
          ? null
          : (current.siteProfile?.report?.profileUrl ?? site.url),
      });
      return true;
    },
    shutdown() {
      closing = true;
      unsubscribe();
      for (const id of active.keys()) stop(id);
      parked.clear();
    },
  };
}
export type SiteProfileService = ReturnType<typeof createSiteProfileService>;
