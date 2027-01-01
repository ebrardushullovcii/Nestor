import { whileActive } from "../while-active";
import { setTimeout as delay } from "node:timers/promises";
import { DiscoveryPageReadError } from "@nestor/contracts";
import { visiblePageText } from "../../page/visible-page-text";
import { CompanionTab } from "../companion-tab";
import { trackPopups } from "../companion-popups";
import { offlineDetail } from "./pinned-browser";
import type { CompanionBrowserRuntime } from "./companion-options";
import type { CompanionState } from "./companion-state";
import { getPinnedState, ensurePinnedConnected } from "./session-methods";

/** Searching and reading job pages. */
export function createReadingMethods(
  runtime: CompanionState,
): Pick<
  CompanionBrowserRuntime,
  "discoveryTabs" | "runAgentDiscovery" | "runDiscovery" | "readRenderedPage"
> {
  return {
    discoveryTabs: runtime.discovery.tabs,
    runAgentDiscovery: runtime.discovery.run,
    runDiscovery() {
      return Promise.reject(
        new Error("Discovery runs in Nestor’s built-in browser."),
      );
    },
    async readRenderedPage(url, options) {
      const address = new URL(url);
      if (
        !["http:", "https:"].includes(address.protocol) ||
        address.username ||
        address.password
      )
        throw new Error("Only website pages can be read.");
      options?.signal?.throwIfAborted();
      const initial = getPinnedState(runtime);
      let pin = initial;
      if (
        !pin.connected &&
        pin.pinnedBrowserId &&
        runtime.transport.ensurePinnedConnected
      ) {
        pin = await ensurePinnedConnected(runtime, { signal: options?.signal });
        options?.signal?.throwIfAborted();
      }
      const browserId = pin.pinnedBrowserId;
      if (!browserId || !pin.connected || browserId !== initial.pinnedBrowserId)
        throw new Error(
          offlineDetail(
            pin.pinnedBrowserId === initial.pinnedBrowserId ? pin : initial,
          ),
        );
      const controller = new AbortController();
      const signal = options?.signal
        ? AbortSignal.any([options.signal, controller.signal])
        : controller.signal;
      let tabId: number | null = null;
      let tab: CompanionTab | null = null;
      const popups = trackPopups(
        runtime.transport,
        browserId,
        (id) => id === tabId,
      );
      try {
        const created = runtime.transport.createTab({ browserId, url });
        const createdTab = await whileActive(signal, () => created).catch(
          (error) => {
            void created
              .then(({ tabId: leakedId }) =>
                runtime.transport
                  .closeTab(browserId, leakedId)
                  .catch(() => undefined),
              )
              .catch(() => undefined);
            throw error;
          },
        );
        tabId = createdTab.tabId;
        tab = new CompanionTab({
          transport: runtime.transport,
          browserId,
          tabId,
          onDetach: (event) => {
            controller.abort(
              new Error(event.detail ?? "The browser tab was detached."),
            );
          },
        });
        tab.signal = signal;
        const activeTab = tab;
        return await whileActive(signal, async () => {
          await activeTab.attach();
          await activeTab.quiet();
          const readSnapshot = async () => {
            const worlds = await activeTab.refreshFrames();
            const main = worlds.find((world) => !world.parentId) ?? worlds[0];
            if (!main)
              throw new Error("The page frame is no longer available.");
            const page = await activeTab.call<{
              html: string;
              finalUrl: string;
              visibleText: string;
              readyState: string;
              httpStatus: number | null;
            }>(
              main,
              `function(){
                const nav = performance.getEntriesByType?.("navigation")?.[0];
                const responseStatus = nav && typeof nav.responseStatus === "number" && nav.responseStatus > 0 ? nav.responseStatus : null;
                return {
                  html: document.documentElement?.outerHTML ?? "",
                  finalUrl: location.href,
                  visibleText: document.body ? (${visiblePageText.toString()})(document.body, { linked: true }) : "",
                  readyState: document.readyState ?? "loading",
                  httpStatus: responseStatus,
                };
              }`,
            );
            const children = await Promise.all(
              worlds
                .filter((world) => world !== main)
                .map((world) =>
                  activeTab
                    .call<string>(
                      world,
                      `function(){return document.body ? (${visiblePageText.toString()})(document.body, { linked: true }) : ""}`,
                    )
                    .catch(() => ""),
                ),
            );
            return {
              html: page.html,
              finalUrl: page.finalUrl || main.url || url,
              visibleText: [page.visibleText, ...children]
                .filter(Boolean)
                .join("\n\n"),
              readyState: page.readyState,
              httpStatus: page.httpStatus,
            };
          };
          const assertStatus = (snapshot: {
            finalUrl: string;
            httpStatus: number | null;
          }) => {
            const httpStatus =
              activeTab.network.mainDocumentStatus ?? snapshot.httpStatus;
            if (httpStatus !== null && httpStatus >= 400)
              throw new DiscoveryPageReadError(httpStatus, snapshot.finalUrl);
            if (snapshot.finalUrl.startsWith("chrome-error://"))
              throw new Error("The page could not be loaded.");
          };
          const settled = (snapshot: {
            html: string;
            visibleText: string;
            readyState: string;
          }) => {
            if (snapshot.readyState !== "complete") return false;
            if (options?.ready) return options.ready(snapshot.html);
            return snapshot.visibleText.trim().length >= 80;
          };
          let snapshot = await readSnapshot();
          assertStatus(snapshot);
          if (!settled(snapshot)) {
            const deadline = Date.now() + 3_000;
            while (Date.now() < deadline && !signal.aborted) {
              await delay(200, undefined, { signal });
              activeTab.check();
              snapshot = await readSnapshot();
              assertStatus(snapshot);
              if (settled(snapshot)) break;
            }
          }
          return {
            html: snapshot.html,
            finalUrl: snapshot.finalUrl,
            visibleText: snapshot.visibleText,
          };
        });
      } finally {
        controller.abort();
        await popups.dispose(!tab?.isDetached);
        if (tab) await tab.dispose(true).catch(() => undefined);
        else if (tabId !== null)
          await runtime.transport
            .closeTab(browserId, tabId)
            .catch(() => undefined);
      }
    },
  };
}
