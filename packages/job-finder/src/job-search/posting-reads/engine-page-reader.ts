import { AsyncLocalStorage } from "node:async_hooks";
import { createHttpPageReader, createHostQueue } from "@nestor/browser-runtime";
import { type ListingSearchEngineDeps } from "../discovery/engine-dependencies";

export function createEnginePageReader(deps: ListingSearchEngineDeps) {
  const browser = createHostQueue({
    limit: () => deps.browserPages?.() ?? 2,
    perHost: 1,
  });
  const profiling = process.env.NESTOR_SEARCH_PROFILE === "1";
  const timing = (
    phase: string,
    startedAt: number,
    fields: Record<string, string | number | boolean>,
  ) => {
    if (profiling)
      console.info(
        "[Search timing]",
        JSON.stringify({
          phase,
          startedAt,
          durationMs: Date.now() - startedAt,
          ...fields,
        }),
      );
  };
  const reads = new AsyncLocalStorage<{ firstFetchAt?: number }>();
  const reader = createHttpPageReader({
    ...(profiling
      ? {
          fetch: (...args: Parameters<typeof fetch>) => {
            const read = reads.getStore();
            if (read) read.firstFetchAt ??= Date.now();
            return fetch(...args);
          },
        }
      : {}),
    readRendered: (url, options) => {
      const queuedAt = Date.now();
      const signal = options.signal ?? new AbortController().signal;
      return browser.run(new URL(url).hostname, signal, async () => {
        const startedAt = Date.now();
        let settleAt: number | null = null;
        let settleMs = 0;
        if (!deps.browserRuntime.readRenderedPage)
          throw new Error("Browser reading is unavailable.");
        try {
          return await deps.browserRuntime.readRenderedPage(url, {
            ...options,
            ...(profiling && options.ready
              ? {
                  ready: (html: string) => {
                    const ready = options.ready!(html);
                    if (!ready) settleAt ??= Date.now();
                    else if (settleAt !== null) {
                      settleMs += Date.now() - settleAt;
                      settleAt = null;
                    }
                    return ready;
                  },
                }
              : {}),
          });
        } finally {
          timing("browser_read", startedAt, {
            url: new URL(url).pathname,
            queueMs: startedAt - queuedAt,
            settleMs:
              settleMs + (settleAt === null ? 0 : Date.now() - settleAt),
          });
        }
      });
    },
  });
  const readPage: typeof reader = (url, options) => {
    if (!profiling || options.rendered) return reader(url, options);
    const startedAt = Date.now();
    const read: { firstFetchAt?: number } = {};
    return reads.run(read, async () => {
      try {
        return await reader(url, options);
      } finally {
        timing("http_read", startedAt, {
          url: new URL(url).pathname,
          queueMs: (read.firstFetchAt ?? Date.now()) - startedAt,
        });
      }
    });
  };

  return { readPage, timing, browser };
}
