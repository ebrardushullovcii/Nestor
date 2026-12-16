import { traceEvent } from "@nestor/core/run-trace";
import { DiscoveryPageReadError } from "@nestor/contracts";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext, Page, Request } from "playwright";
import { readPageLinkedText } from "./page-linked-text";
import { withPageConnectionLiveness } from "./browser-navigation";
import { withBrowserReadLiveness } from "./browser-read-liveness";

// Use the same quiet interval as Companion. A site's animation, analytics
// poll or permanent connection must not keep an incomplete page from the agent.
const RENDER_QUIET_MS = 500;

/** Capture a page in its own tab, including content mounted after DOMContentLoaded. */
export async function readRenderedPageHtml(
  context: BrowserContext,
  url: string,
  options: {
    signal?: AbortSignal | undefined;
    onPage?: (page: Page) => void | Promise<void>;
    ready?: (html: string) => boolean;
  } = {},
): Promise<{ html: string; finalUrl: string; visibleText: string }> {
  const address = new URL(url);
  if (
    !["http:", "https:"].includes(address.protocol) ||
    address.username ||
    address.password
  )
    throw new Error("Only website pages can be read.");
  options.signal?.throwIfAborted();
  const page = await context.newPage();
  let activity = performance.now();
  const resources = new Set<string>();
  const progress = (request: Request) => {
    const type = request.resourceType();
    if (type !== "script" && type !== "fetch" && type !== "xhr") return;
    const url = URL.parse(request.url());
    if (!url || request.serviceWorker?.() || request.frame() !== page.mainFrame()) return;
    const key = type + " " + url.origin + url.pathname;
    if (resources.has(key)) return;
    resources.add(key);
    activity = performance.now();
  };
  if (options.ready) page.on("requestfinished", progress);
  try {
    await options.onPage?.(page);
    // Active navigation can outlast any wall clock. Only connection silence
    // or the person's Stop interrupts it. Never wait for semantic markup or
    // networkidle here: ads/animation can keep either changing indefinitely.
    traceEvent("search_page_started", { url, rendered: true });
    const response = await withPageConnectionLiveness(
      page,
      () => page.goto(url, { waitUntil: "domcontentloaded", timeout: 0 }),
      options.signal,
    );
    traceEvent("search_page_fetched", {
      url,
      finalUrl: page.url(),
      rendered: true,
      status: response?.status() ?? null,
    });
    if (response && response.status() >= 400)
      throw new DiscoveryPageReadError(
        response.status(),
        page.url() || response.url(),
      );
    return await withBrowserReadLiveness(
      page,
      async () => {
        let html = await page.content();
        // Give a script shell a chance to mount. The caller's readiness hint
        // can finish the read early. A quiet page is returned even when the
        // hint never matches, so the model can still use the current evidence.
        if (options.ready && /<script[\s>]/iu.test(html)) {
          activity = performance.now();
          while (!options.ready(html)) {
            const observed = activity;
            const remaining = observed + RENDER_QUIET_MS - performance.now();
            if (remaining > 0) await delay(remaining, undefined, { signal: options.signal });
            if (page.isClosed()) throw new Error("The browser page closed during the read.");
            html = await page.content();
            if (activity === observed) break;
          }
        }
        return {
          html,
          finalUrl: page.url(),
          visibleText: await readPageLinkedText(page),
        };
      },
      options.signal,
    );
  } finally {
    if (options.ready) page.off("requestfinished", progress);
    await page.close().catch(() => undefined);
  }
}
