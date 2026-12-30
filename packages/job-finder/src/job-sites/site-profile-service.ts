import {
  getAiProviderAccessFailure,
  withModelUsageContext,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  createApplyPageHands,
  runSiteProfileAgent,
} from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  browserAgentPermissionsOf,
  intendedAccountEmail,
  type JobSite,
  type JobSiteProfileState,
} from "@nestor/contracts";
import type { JobFinderRepository } from "@nestor/db";
import { readSavedApplicationAnswers } from "@nestor/db/applications";
import { createJobSitesStore, type JobStore } from "@nestor/db/job-store";
import {
  originalProfileResume,
  toApplyLlmClient,
} from "../applying/agent-application-preparation";

interface Setup {
  url: string;
  controller: AbortController;
  startedAt: string;
  tab: Promise<string | null>;
  resolveTab: (id: string | null) => void;
}

/** Account work has its own lifetime. It shares the browser and the person's
 * facts with Apply without creating a job, an application or a send attempt. */
export function createSiteProfileService(deps: {
  store: JobStore;
  repository: Pick<
    JobFinderRepository,
    "getProfile" | "getSearchPreferences" | "getSettings"
  >;
  browser: Pick<BrowserSessionRuntime, "withTaskPage" | "openSession">;
  aiClient: Pick<JobFinderAiClient, "chatWithTools" | "getStatus">;
  waitForBrowserReady?: () => Promise<void>;
  onExplicitUserStart?: () => void;
}) {
  const sites = createJobSitesStore(deps.store);
  const active = new Map<number, Setup>();
  const parked = new Map<
    number,
    { url: string; tabId: string; reportedAt: string | null }
  >();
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

  async function run(site: JobSite, task: Setup) {
    const { id, url } = site;
    const { signal } = task.controller;
    let issue = "Couldn't open the site. Try again or sign in yourself.";
    let failure: JobSiteProfileState["failure"] = null;
    try {
      const { browser, aiClient, repository } = deps;
      if (!browser.withTaskPage) {
        issue = "Open the built-in browser to set up your site profile.";
        throw new Error(issue);
      }
      const status = aiClient.getStatus("apply");
      const llmClient = toApplyLlmClient(aiClient);
      if (!status.ready || !llmClient) {
        issue =
          "Connect your AI account in Settings, then try again. You can also sign in yourself.";
        failure = "ai_not_connected";
        throw new Error(issue);
      }
      deps.onExplicitUserStart?.();
      await deps.waitForBrowserReady?.();
      signal.throwIfAborted();
      issue = "Couldn't read your saved profile. Try again.";
      const [profile, preferences, settings] = await Promise.all([
        repository.getProfile(),
        repository.getSearchPreferences(),
        repository.getSettings(),
      ]);
      signal.throwIfAborted();
      const original = originalProfileResume(profile.baseResume);
      const resume = original
        ? {
            name: original.fileName,
            mimeType: original.mimeType,
            loadBytes: original.loadBytes,
          }
        : null;
      const savedAnswers = readSavedApplicationAnswers(deps.store);
      const intendedEmail = intendedAccountEmail(profile);
      issue =
        "Couldn't finish setup. Check what's saved on the site before trying again.";
      const { value: report, tabId } = await withModelUsageContext(
        { siteId: id },
        () =>
          browser.withTaskPage!(
            {
              url,
              label: `Setting up your profile on ${site.label}`,
              signal,
              onTab: task.resolveTab,
            },
            async (mechanics, taskSignal) => {
              const value = await runSiteProfileAgent({
                hands: createApplyPageHands(mechanics),
                llmClient,
                site,
                profile,
                preferences,
                savedAnswers,
                browserPermissions: browserAgentPermissionsOf(settings),
                intendedEmail,
                resume,
                signal: taskSignal,
                modelContextWindowTokens:
                  status.modelContextWindowTokens ?? undefined,
              });
              taskSignal.throwIfAborted();
              return {
                value,
                keepOpen:
                  !value.profileUrl ||
                  !!value.personStep ||
                  value.remaining.length > 0 ||
                  value.account === "sign_in_needed" ||
                  value.profile === "partial",
              };
            },
          ),
      );
      if (active.get(id) !== task) return;
      issue = "Couldn't save the setup report. Check the profile on the site.";
      const state = sites.recordSiteProfile(id, url, {
        during: "setup",
        startedAt: task.startedAt,
        intendedEmail,
        report,
        originalFileName: resume?.name ?? null,
      });
      if (tabId && state)
        parked.set(id, { url, tabId, reportedAt: state.reportedAt });
      else parked.delete(id);
    } catch (error) {
      if (active.get(id) !== task) return;
      const prior = sites.get(id)?.siteProfile;
      if (prior?.startedAt !== task.startedAt || prior.status !== "running")
        return;
      if (getAiProviderAccessFailure(error)) {
        issue =
          "Restore access to your AI account in Settings, then try again.";
        failure = "ai_access";
      }
      // Browser/provider errors can include private addresses or account data.
      sites.setSiteProfile(id, url, {
        ...prior,
        status: "failed",
        error: issue,
        failure,
      });
    } finally {
      if (active.get(id) === task) active.delete(id);
      task.resolveTab(null);
    }
  }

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
      const state: JobSiteProfileState = {
        status: "running",
        startedAt: task.startedAt,
        reportedAt: prior?.reportedAt ?? null,
        ...(prior?.intendedEmail !== undefined
          ? { intendedEmail: prior.intendedEmail }
          : {}),
        ...(prior?.reportedDuring
          ? { reportedDuring: prior.reportedDuring }
          : {}),
        reviewedAt: prior?.reviewedAt ?? null,
        creationReportedAt: prior?.creationReportedAt ?? null,
        originalFileName: prior?.originalFileName ?? null,
        report: prior?.report ?? null,
        error: null,
      };
      if (!sites.setSiteProfile(id, site.url, state))
        throw new Error("That job site has changed.");
      active.set(id, task);
      void run(site, task);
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
