import type { Frame, Page } from "playwright";

const DOCUMENT_QUIET_MS = 300;

/** A quiet page with no observed progress may still be waiting for the site. */
export async function waitForPageSettle(page: Page, milliseconds: number) {
  const duration = Math.max(0, milliseconds);
  if (!duration || page.isClosed()) return;
  const deadline = performance.now() + duration;
  await new Promise<void>((resolve) => {
    let generation = 0;
    const finish = () => {
      generation++;
      clearTimeout(timer);
      page.off("framenavigated", navigated);
      page.off("close", finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.ceil(duration));
    const observe = (navigationCommitted: boolean) => {
      const current = ++generation;
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= DOCUMENT_QUIET_MS) return;
      // The observer lives in its own document. Navigation discards it and
      // starts a fresh observation after the new main frame has committed.
      void page
        .evaluate(
          ({ remaining, quietMs, navigationCommitted }) =>
            new Promise<boolean>((resolve) => {
              const navigation = performance.getEntriesByType(
                "navigation",
              )[0] as PerformanceNavigationTiming | undefined;
              let loaded =
                document.readyState === "complete" ||
                (navigation?.domContentLoadedEventStart ?? 0) > 0;
              let progressed = navigationCommitted || !loaded;
              let quiet: ReturnType<typeof setTimeout> | undefined;
              const finish = (settled: boolean) => {
                clearTimeout(deadline);
                clearTimeout(quiet);
                observer.disconnect();
                document.removeEventListener(
                  "DOMContentLoaded",
                  loadedDocument,
                );
                resolve(settled);
              };
              const check = () => {
                clearTimeout(quiet);
                if (progressed && loaded)
                  quiet = setTimeout(() => finish(true), quietMs);
              };
              const progress = () => {
                progressed = true;
                check();
              };
              const loadedDocument = () => {
                loaded = true;
                progress();
              };
              const observer = new MutationObserver(progress);
              const deadline = setTimeout(() => finish(false), remaining);
              observer.observe(document, {
                subtree: true,
                childList: true,
                attributes: true,
                characterData: true,
              });
              document.addEventListener("DOMContentLoaded", loadedDocument);
              check();
            }),
          { remaining, quietMs: DOCUMENT_QUIET_MS, navigationCommitted },
        )
        .then((settled) => {
          if (settled && current === generation) finish();
        })
        .catch(() => {
          // A replaced execution context is normal during navigation. If
          // observation is unavailable, the requested wait still applies.
        });
    };
    const navigated = (frame: Frame) => {
      if (frame === page.mainFrame()) observe(true);
    };
    page.on("framenavigated", navigated);
    page.on("close", finish);
    observe(false);
  });
}
