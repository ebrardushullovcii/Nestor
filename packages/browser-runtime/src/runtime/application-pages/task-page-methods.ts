import { isVerificationMailboxUrl } from "@nestor/core/run-trace";

import { readRenderedPageHtml } from "../../page/rendered-page-reader";
import type { Page } from "playwright";
import type { BrowserSessionRuntime } from "../../shared/runtime-types";

import type { RuntimeState } from "../playwright-runtime-state";
import { createSitePageMechanics } from "../discovery/discovery-bridges";
import { navigatePageToTarget } from "./target-page";
import {
  reserveEmbeddedApplicationTab,
  createDiscoveryPageAbortBinding,
} from "./embedded-tabs";
import { usePage } from "./page-use";
import { getContext } from "../chrome-session/connect-browser";
import { markPrivateTracePage } from "../../page/page-trace/trace-privacy";
import { createPlaywrightApplyPageSession } from "../../apply-page/create-apply-page";

/** Pages opened for one task and closed after it. */
export function createTaskPageMethods(
  runtime: RuntimeState,
): Pick<BrowserSessionRuntime, "withTaskPage" | "readRenderedPage"> {
  return {
    async withTaskPage({ url, signal, host, privatePage }, run) {
      signal.throwIfAborted();
      const context = await getContext(runtime, signal);
      const releaseReservation = runtime.usesEmbeddedBrowserHost
        ? await reserveEmbeddedApplicationTab(
            context,
            signal,
            undefined,
            host?.onWaitingForBrowserTab,
            runtime.hostTabCount,
            runtime.hostWorkingTabCount,
            runtime.hostHasCapacity,
          )
        : undefined;
      const abort = createDiscoveryPageAbortBinding(signal);
      // Track only pages created by this task, including site-opened windows.
      // A context can also contain personal tabs and live application drafts.
      const owned = new Map<Page, () => void>();
      const track = (page: Page) => {
        if (owned.has(page)) return;
        owned.set(page, usePage(runtime, page));
        page.on("popup", track);
      };
      const claim = async (page: Page) => {
        track(page);
        signal.throwIfAborted();
        await host?.onAutomationPage?.(page);
        signal.throwIfAborted();
      };
      let parked = false;
      try {
        signal.throwIfAborted();
        const page = await context.newPage();
        releaseReservation?.();
        if (privatePage || isVerificationMailboxUrl(url)) {
          markPrivateTracePage(page);
        }
        abort.onPageResolved(page);
        await claim(page);
        // The session keeps live popup openers intact across account redirects.
        const session = createPlaywrightApplyPageSession({
          page,
          signal,
          onPage: claim,
        });
        await navigatePageToTarget({
          page,
          targetUrl: url,
          timeout: 0,
          signal,
        });
        signal.throwIfAborted();
        const hands = createSitePageMechanics(session, host ?? {});
        if (host?.prepareBrowserCredentials)
          hands.prepareBrowserCredentials = host.prepareBrowserCredentials;
        const { value, keepOpen } = await run(hands, signal);
        signal.throwIfAborted();
        if (!keepOpen || page.isClosed()) return { value, tabId: null };
        // Leave the original page and its sign-in flow, never a temporary
        // tab opened by the model (for example a mailbox).
        await hands.closeAuxiliaryTabs?.();
        signal.throwIfAborted();
        const tabId = (await host?.parkPage(page)) ?? null;
        signal.throwIfAborted();
        parked = true;
        return { value, tabId };
      } catch (error) {
        signal.throwIfAborted();
        throw error;
      } finally {
        abort.dispose();
        releaseReservation?.();
        for (const [page, release] of owned) {
          page.off("popup", track);
          release();
        }
        if (!parked) {
          await Promise.all(
            [...owned.keys()].map(async (page) => {
              if (!page.isClosed()) await page.close().catch(() => undefined);
            }),
          );
        }
      }
    },
    async readRenderedPage(url, readOptions) {
      const context = await getContext(runtime, readOptions?.signal);
      let releaseReservedTab: (() => void) | null = null;
      let releasePageUse: (() => void) | null = null;
      const pageAbortBinding = createDiscoveryPageAbortBinding(
        readOptions?.signal,
      );
      try {
        if (runtime.usesEmbeddedBrowserHost) {
          releaseReservedTab = await reserveEmbeddedApplicationTab(
            context,
            readOptions?.signal,
            undefined,
            undefined,
            runtime.hostTabCount,
            runtime.hostWorkingTabCount,
            runtime.hostHasCapacity,
            6,
          );
        }
        return await readRenderedPageHtml(context, url, {
          ...readOptions,
          onPage: async (page) => {
            releaseReservedTab?.();
            releaseReservedTab = null;
            releasePageUse?.();
            releasePageUse = usePage(runtime, page);
            pageAbortBinding.onPageResolved(page);
            await readOptions?.onPage?.(page);
          },
        });
      } finally {
        releaseReservedTab?.();
        (releasePageUse as (() => void) | null)?.();
        pageAbortBinding.dispose();
      }
    },
  };
}
