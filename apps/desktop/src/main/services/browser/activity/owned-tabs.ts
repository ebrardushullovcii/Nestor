import type { AgentDiscoveryOptions } from "@nestor/browser-runtime";
import type {
  BrowserGenerateAccountInput,
  BrowserResolveAccountInput,
} from "@nestor/contracts";
import { browserDisplayUrl } from "../embedded/page-lifecycle/browser-navigation";
import type {
  ClaimAutomationPage,
  ClaimedAutomationTabs,
} from "../embedded/automation/run-automation";
import type { ActivityState } from "./activity-state";

export async function ownedTab(
  activity: ActivityState,
  claimedTabs: () => Promise<string[]>,
  url: string,
) {
  const owned = new Set(await claimedTabs());
  const displayUrl = browserDisplayUrl(url);
  return activity.browser
    .getState()
    .tabs.find(
      (tab) => owned.has(tab.id) && browserDisplayUrl(tab.url) === displayUrl,
    );
}

export async function generateOwnedAccount(
  activity: ActivityState,
  claimedTabs: () => Promise<string[]>,
  input: BrowserGenerateAccountInput,
) {
  const tab = await ownedTab(activity, claimedTabs, input.url);
  return tab
    ? activity.browser.generateAccountCredential(
        tab.id,
        input.username,
        input.targets,
      )
    : {
        ok: false,
        credentialId: null,
        origin: null,
        username: input.username,
        message: "The owned account tab is unavailable; observe again.",
      };
}

export async function resolveOwnedAccount(
  activity: ActivityState,
  claimedTabs: () => Promise<string[]>,
  input: BrowserResolveAccountInput,
) {
  for (const tabId of await claimedTabs())
    if (activity.browser.resolveAccountCredential(tabId, input)) return true;
  return false;
}

export async function prepareOwnedCredentials(
  activity: ActivityState,
  claimedTabs: () => Promise<string[]>,
  url: string,
): Promise<boolean> {
  const owned = new Set(await claimedTabs());
  // UI tabs omit queries/fragments; compare the observed URL the same way.
  // The vault still checks the live document, form and saved exact origin.
  const displayUrl = browserDisplayUrl(url);
  if (!displayUrl || displayUrl === "about:blank") return false;
  const matches = activity.browser
    .getState()
    .tabs.filter(
      (tab) => owned.has(tab.id) && browserDisplayUrl(tab.url) === displayUrl,
    );
  if (matches.length !== 1) return false;
  return (
    activity.browser
      .prepareAgentCredentials?.(matches[0]!.id)
      .catch(() => false) ?? false
  );
}

export function pageHost(
  activity: ActivityState,
  claimPage: ClaimAutomationPage,
  claimedTabs: ClaimedAutomationTabs,
  onTab?: (tabId: string) => void,
) {
  return {
    onAutomationPage: async (page) => {
      claimPage(page);
      const tabs = await claimedTabs();
      if (onTab && tabs[0]) {
        onTab(tabs[0]);
        onTab = undefined;
      }
    },
    prepareBrowserCredentials: (url) =>
      prepareOwnedCredentials(activity, claimedTabs, url),
    generateAccountCredential: (input) =>
      generateOwnedAccount(activity, claimedTabs, input),
    resolveAccountCredential: (input) =>
      resolveOwnedAccount(activity, claimedTabs, input),
    listAccountDrafts: async (url) => {
      const tab = await ownedTab(activity, claimedTabs, url);
      return tab
        ? activity.browser.listAccountDrafts(tab.id)
        : activity.missingTab;
    },
    fillAccountDraft: async ({ url, target, credentialId }) => {
      const tab = await ownedTab(activity, claimedTabs, url);
      return tab
        ? activity.browser.fillAccountDraft(tab.id, credentialId, target)
        : false;
    },
    listSavedCredentials: async (url) => {
      const tab = await ownedTab(activity, claimedTabs, url);
      return tab
        ? activity.browser.listAgentCredentials(tab.id)
        : activity.missingTab;
    },
    fillSavedCredential: async ({ url, target, credentialId }) => {
      const tab = await ownedTab(activity, claimedTabs, url);
      return tab
        ? activity.browser.fillAgentCredential(tab.id, credentialId, target)
        : false;
    },
  } satisfies Partial<AgentDiscoveryOptions>;
}
