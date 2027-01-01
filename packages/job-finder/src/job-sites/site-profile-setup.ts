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
import type { createJobSitesStore, JobStore } from "@nestor/db/job-store";
import {
  originalProfileResume,
  toApplyLlmClient,
} from "../applying/preparation/agent-application-preparation";

export interface Setup {
  url: string;
  controller: AbortController;
  startedAt: string;
  tab: Promise<string | null>;
  resolveTab: (id: string | null) => void;
}

export type SiteProfileSetupDeps = {
  store: JobStore;
  repository: Pick<
    JobFinderRepository,
    "getProfile" | "getSearchPreferences" | "getSettings"
  >;
  browser: Pick<BrowserSessionRuntime, "withTaskPage" | "openSession">;
  aiClient: Pick<JobFinderAiClient, "chatWithTools" | "getStatus">;
  waitForBrowserReady?: () => Promise<void>;
  onExplicitUserStart?: () => void;
};
export interface SiteProfileTasks {
  active: Map<number, Setup>;
  parked: Map<
    number,
    { url: string; tabId: string; reportedAt: string | null }
  >;
}
export async function runSiteProfileSetup(
  site: JobSite,
  task: Setup,
  deps: SiteProfileSetupDeps,
  context: SiteProfileTasks & { sites: ReturnType<typeof createJobSitesStore> },
) {
  const { sites, active, parked } = context;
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
      issue = "Restore access to your AI account in Settings, then try again.";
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
