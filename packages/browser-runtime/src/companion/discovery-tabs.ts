import { whileActive } from "./while-active";
import { randomUUID } from "node:crypto";
import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
} from "../shared/runtime-types";
import {
  createCompanionCdpPage,
  type CompanionCdpPage,
} from "./companion-cdp-page";
import type {
  CompanionTransport,
  CompanionPinnedState,
} from "./companion-transport";
import { runCompanionDiscovery } from "./companion-discovery";

interface DiscoveryTab {
  id: string;
  site: string | undefined;
  browserId: string;
  page: CompanionCdpPage;
  controller: AbortController;
  working: boolean;
  retry?: () => Promise<void>;
  continueRequested?: boolean;
  checking?: boolean;
  showProgress?: (checking: boolean) => void;
  unsubscribe: () => void;
}

function siteOf(options: AgentDiscoveryOptions) {
  const ids = options.searchRequest?.sourceIds;
  return ids?.length === 1 ? String(ids[0]) : undefined;
}

/** A parked tab belongs to a single source. Never locate it by URL, window or active tab. */
export function createDiscoveryTabs(
  transport: CompanionTransport,
  ensure: (options: {
    signal?: AbortSignal | undefined;
  }) => Promise<CompanionPinnedState>,
) {
  const pages = new Map<string, DiscoveryTab>();
  const release = async (id: string, close = true) => {
    const tab = pages.get(id);
    if (!tab) return;
    pages.delete(id);
    tab.unsubscribe();
    tab.controller.abort();
    await tab.page.dispose(close);
  };
  const assertPin = (browserId: string) => {
    const pin = transport.getPinnedState();
    if (!pin.connected || pin.pinnedBrowserId !== browserId)
      throw new Error(
        "Reconnect the selected browser profile to continue this search.",
      );
  };
  const tabs: NonNullable<BrowserSessionRuntime["discoveryTabs"]> = {
    has: (id) => pages.has(id),
    async focus(id) {
      const tab = pages.get(id);
      if (!tab) return false;
      assertPin(tab.browserId);
      await transport.focusTab(tab.browserId, tab.page.active.id);
      return true;
    },
    release,
    onContinue(id, retry) {
      const tab = pages.get(id);
      if (!tab) return;
      tab.retry = retry;
      if (tab.continueRequested) requestRetry(tab);
    },
    setChecking(id, checking) {
      pages.get(id)?.showProgress?.(checking);
    },
  };
  const requestRetry = (tab: DiscoveryTab) => {
    if (tab.working || tab.checking || !pages.has(tab.id)) return;
    if (!tab.retry) {
      tab.continueRequested = true;
      return;
    }
    tab.continueRequested = false;
    tab.showProgress?.(true);
    void tab.retry().catch(() => tab.showProgress?.(false));
  };
  const open = async (
    browserId: string,
    url: string | undefined,
    site: string | undefined,
    signal?: AbortSignal,
  ) => {
    if (!url) throw new Error("Choose a job site to search.");
    const target = new URL(url);
    if (
      !["https:", "http:"].includes(target.protocol) ||
      target.username ||
      target.password
    )
      throw new Error("Only website pages can be read.");
    signal?.throwIfAborted();
    const id = randomUUID();
    const controller = new AbortController();
    const pending = transport.createTab({
      browserId,
      url,
      keepOpen: true,
    });
    const { tabId } = signal
      ? await whileActive(signal, () => pending).catch((error) => {
          // Creating a tab can finish after Stop. Release only that late tab.
          void pending
            .then((tab) => transport.closeTab(browserId, tab.tabId))
            .catch(() => undefined);
          throw error;
        })
      : await pending;
    try {
      signal?.throwIfAborted();
      assertPin(browserId);
    } catch (error) {
      await transport.closeTab(browserId, tabId).catch(() => undefined);
      throw error;
    }
    const page = await createCompanionCdpPage({
      transport,
      browserId,
      tabId,
      signal: signal
        ? AbortSignal.any([controller.signal, signal])
        : controller.signal,
      onDetach(event) {
        if (event.tabId !== tabId) return;
        controller.abort();
        void release(id, false).catch(() => undefined);
      },
    });
    const tab: DiscoveryTab = {
      id,
      site,
      browserId,
      controller,
      page,
      working: false,
      unsubscribe: () => undefined,
    };
    pages.set(id, tab);
    return tab;
  };
  const waitForPerson = async (
    tab: DiscoveryTab,
    siteLabel: string,
    verification: boolean,
  ) => {
    const { page, id, browserId } = tab;
    const current = page.active;
    await current.setFocusEmulated(false);
    const waiting = {
      state: "waiting" as const,
      label:
        (!verification ? "Sign in to " : "Finish verification on ") + siteLabel,
      detail: "Finish the step on this page, then continue the search.",
      actionLabel: "Continue",
    };
    tab.checking = false;
    tab.showProgress = (checking: boolean) => {
      if (!pages.has(id) || tab.working || tab.checking === checking) return;
      tab.checking = checking;
      void transport
        .setPageStatus(
          browserId,
          current.id,
          checking
            ? { state: "running", label: "Checking " + siteLabel }
            : waiting,
        )
        .catch(() => undefined);
    };
    tab.unsubscribe = transport.onPageContinue(browserId, current.id, () =>
      requestRetry(tab),
    );
    await transport.setPageStatus(browserId, current.id, waiting);
  };
  tabs.reopen = async (site, verification, retry) => {
    const browserId = transport.getPinnedState().pinnedBrowserId;
    if (!browserId) return null;
    await ensure({});
    assertPin(browserId);
    const tab = await open(browserId, site.url, String(site.id));
    try {
      tab.retry = retry;
      await waitForPerson(tab, site.label, verification);
      await tabs.focus(tab.id);
      return tab.id;
    } catch (error) {
      await release(tab.id);
      throw error;
    }
  };
  const run: NonNullable<BrowserSessionRuntime["runAgentDiscovery"]> = async (
    source,
    options,
  ) => {
    options.signal?.throwIfAborted();
    const initial = transport.getPinnedState().pinnedBrowserId;
    const pin = await ensure({ signal: options.signal });
    options.signal?.throwIfAborted();
    if (!initial || !pin.connected || pin.pinnedBrowserId !== initial)
      throw new Error(
        "Reconnect the selected browser profile to search this site.",
      );
    const held = options.resumeDiscoveryTabId
      ? pages.get(options.resumeDiscoveryTabId)
      : undefined;
    if (held && (held.site !== siteOf(options) || held.browserId !== initial))
      throw new Error(
        "This page belongs to another job site or browser profile.",
      );
    if (held?.working)
      throw new Error("This job site is already being checked.");
    const tab =
      held ??
      (await open(
        initial,
        options.startingUrls[0],
        siteOf(options),
        options.signal,
      ));
    const { page, controller, browserId, id } = tab;
    tab.working = true;
    tab.unsubscribe();
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    page.setSignal(signal);
    let parked = false;
    try {
      signal.throwIfAborted();
      assertPin(browserId);
      await page.active.setFocusEmulated(true);
      await transport.setPageStatus(browserId, page.active.id, {
        state: "running",
        label: "Searching " + options.siteLabel,
      });
      await whileActive(signal, () => page.active.quiet());
      const result = await whileActive(signal, () =>
        runCompanionDiscovery(source, { ...options, signal }, page),
      );
      signal.throwIfAborted();
      assertPin(browserId);
      const metadata = result.agentMetadata;
      const reason = metadata?.accessBlockerReason;
      if (
        !tab.site ||
        options.requestedListing ||
        !options.dedicatedPage ||
        !metadata?.parkedTab ||
        (reason !== "auth_required" && reason !== "site_protection")
      )
        return result;

      await waitForPerson(tab, options.siteLabel, reason === "site_protection");
      signal.throwIfAborted();
      page.setSignal(controller.signal);
      parked = true;
      return {
        ...result,
        agentMetadata: {
          ...metadata,
          parkedTab: { ...metadata.parkedTab, tabId: id },
        },
      };
    } finally {
      tab.working = false;
      if (!parked) await release(id).catch(() => undefined);
      else if (tab.continueRequested) requestRetry(tab);
    }
  };
  return {
    run,
    tabs,
    hasPages: () => pages.size > 0,
    close: async () => {
      await Promise.all([...pages.keys()].map((id) => release(id)));
    },
  };
}
