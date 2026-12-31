import { reportSelfLimitHit } from "@nestor/core";
import type { BrowserContext, Page } from "playwright";

const pendingEmbeddedApplicationTabs = new WeakMap<BrowserContext, number>();

/** Takes a tab now if the browser has room; never waits. */
export function takeEmbeddedApplicationTab(
  context: BrowserContext,
  hostTabCount?: () => number,
  hostWorkingTabCount?: () => number,
  hostHasCapacity?: (reservedTabs: number) => boolean,
  spareWorkingTabs = 0,
): (() => void) | null {
  const pending = pendingEmbeddedApplicationTabs.get(context) ?? 0;
  const occupied =
    Math.max(
      context.pages().filter((page) => !page.isClosed()).length,
      hostTabCount?.() ?? 0,
    ) + pending;
  const working = hostWorkingTabCount
    ? hostWorkingTabCount() + pending
    : occupied;
  // The native host owns its capacity, including tabs hidden from CDP.
  // Keep the old bounded fallback only for hosts without that capability.
  if (
    !(hostHasCapacity
      ? hostHasCapacity(pending + spareWorkingTabs)
      : working < 7 && occupied < (hostWorkingTabCount ? 15 : 7))
  )
    return null;
  pendingEmbeddedApplicationTabs.set(context, pending + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (pendingEmbeddedApplicationTabs.get(context) ?? 1) - 1;
    if (remaining > 0) pendingEmbeddedApplicationTabs.set(context, remaining);
    else pendingEmbeddedApplicationTabs.delete(context);
  };
}

export async function reserveEmbeddedApplicationTab(
  context: BrowserContext,
  signal?: AbortSignal,
  closeIdlePage?: () => Promise<boolean>,
  /**
   * Told once when the browser is full and this application waits for a
   * tab. The application waits until a tab frees or it is stopped; the
   * callback lets the caller show that wait on the application.
   */
  onWaiting?: () => void,
  /** The host's own count of open tabs, when it has tabs automation cannot see. */
  hostTabCount?: () => number,
  hostWorkingTabCount?: () => number,
  hostHasCapacity?: (reservedTabs: number) => boolean,
  /** Native working slots left for other workflows when admitting a search. */
  spareWorkingTabs = 0,
): Promise<() => void> {
  // Reserve atomically before creating a page. Native hosts account for their
  // own working/retained tabs; older hosts retain the conservative fallback.
  const startedAt = Date.now();
  let toldWaiting = false;
  let reportedCapacity = false;
  while (true) {
    signal?.throwIfAborted();
    const release = takeEmbeddedApplicationTab(
      context,
      hostTabCount,
      hostWorkingTabCount,
      hostHasCapacity,
      spareWorkingTabs,
    );
    if (release) return release;
    // An empty tab nobody uses (the browser's startup tab) is not worth a
    // form: close it before waiting on the person.
    if (closeIdlePage && (await closeIdlePage())) continue;
    if (!reportedCapacity) {
      reportedCapacity = true;
      reportSelfLimitHit({
        limit: "application_tabs",
        kind: "concurrency",
        value: hostHasCapacity
          ? "host capacity"
          : hostWorkingTabCount
            ? "7 working / 15 total"
            : 7,
        where: "browser-runtime/reserveEmbeddedApplicationTab",
      });
    }
    if (onWaiting) {
      if (!toldWaiting && Date.now() - startedAt >= 2_000) {
        toldWaiting = true;
        onWaiting();
      }
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, 250);
      const onAbort = () => {
        clearTimeout(timer);
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new DOMException("Aborted", "AbortError"),
        );
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

/** Binds Stop to the currently resolved page, including during navigation. */
export function createDiscoveryPageAbortBinding(signal?: AbortSignal): {
  dispose: () => void;
  onPageResolved: (page: Page) => void;
} {
  let page: Page | null = null;
  const closePageOnAbort = () => {
    if (page && !page.isClosed()) {
      void page.close().catch(() => undefined);
    }
  };
  signal?.addEventListener("abort", closePageOnAbort, { once: true });

  return {
    dispose: () => signal?.removeEventListener("abort", closePageOnAbort),
    onPageResolved: (resolvedPage) => {
      page = resolvedPage;
      if (signal?.aborted) {
        closePageOnAbort();
      }
    },
  };
}
