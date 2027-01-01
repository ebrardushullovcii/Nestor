import { traceEvent } from "@nestor/core/run-trace";
import { createHostQueue } from "../pacing/host-queue";
import { createConnectionIdleTimeout } from "@nestor/core";
import {
  DiscoveryPageReadError,
  type ReadDiscoveryPostingPage,
} from "@nestor/contracts";

/** A Retry-After value as an epoch time, or NaN when absent or unreadable. */
function retryAfterAt(value: string | null): number {
  if (!value) return NaN;
  return /^\d+(?:\.\d+)?$/u.test(value)
    ? Date.now() + Number(value) * 1000
    : Date.parse(value);
}

function waitUntil(until: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const ms = until - Date.now();
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error ? signal.reason : new Error("Cancelled"),
      );
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

const MAX_RATE_LIMIT_RETRIES = 4;
const MAX_BACKOFF_WAIT_MS = 16_000;
const MAX_RETRY_AFTER_WAIT_MS = 180_000;

function respondingHostOf(
  responseUrl: string | undefined,
  fallbackHost: string,
): string {
  if (responseUrl) {
    try {
      return new URL(responseUrl).hostname;
    } catch {
      // Fall back to the requested host when the response URL is unavailable.
    }
  }
  return fallbackHost;
}

function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./u, "");
}

/**
 * Read-only HTTP mechanics. A site's request to slow down is honoured per
 * responding host across concurrent HTTP and browser reads: its Retry-After
 * when given (within a reasonable single-listing wait), otherwise a bounded
 * wait that doubles each time the host refuses again after waiting, and resets
 * once it answers. Redirecting off-site paces only the responding host so an
 * external employer's 429 never throttles an aggregator board. After bounded
 * retries, the single URL settles honestly with DiscoveryPageReadError instead
 * of looping forever.
 */
export function createHttpPageReader(
  options: {
    fetch?: typeof globalThis.fetch;
    readRendered?: ReadDiscoveryPostingPage;
    idleTimeoutMs?: number;
  } = {},
): ReadDiscoveryPostingPage {
  const request = options.fetch ?? globalThis.fetch;
  const queue = createHostQueue({ limit: 16, perHost: 4 });
  const pacing = new Map<string, { until: number; wait: number }>();
  const refused = (
    host: string,
    status: number,
    retryAfter: string | null,
  ): { until: number; waitMs: number } => {
    const now = Date.now();
    const state = pacing.get(host) ?? { until: 0, wait: 0 };
    const requested = retryAfterAt(retryAfter);
    if (Number.isFinite(requested)) {
      const bounded = Math.min(requested, now + MAX_RETRY_AFTER_WAIT_MS);
      state.until = Math.max(state.until, bounded);
    } else if (state.until <= now) {
      // Concurrent refusals during one wait are the same request to slow down.
      state.wait = state.wait
        ? Math.min(state.wait * 2, MAX_BACKOFF_WAIT_MS)
        : 1000;
      state.until = now + state.wait;
    }
    pacing.set(host, state);
    queue.pause(host, state.until);
    const waitMs = Math.max(0, state.until - now);
    traceEvent("search_host_paced", {
      host,
      status,
      retryAfter,
      waitMs,
    });
    return {
      until: state.until,
      waitMs: Number.isFinite(requested)
        ? Math.max(0, requested - now)
        : waitMs,
    };
  };
  const answered = (host: string) => {
    const state = pacing.get(host);
    if (state) state.wait = 0;
  };
  return async (url, readOptions) => {
    const address = new URL(url);
    if (
      !["http:", "https:"].includes(address.protocol) ||
      address.username ||
      address.password
    )
      throw new Error("Only website pages can be read.");
    if (readOptions.rendered) {
      if (readOptions.jsonQuery)
        throw new Error("A JSON search query cannot navigate a browser page.");
      if (!options.readRendered)
        throw new Error("This listing needs a browser read.");
      const signal = readOptions.signal ?? new AbortController().signal;
      let rateLimitRetries = 0;
      let waitHost = address.hostname;
      for (;;) {
        await waitUntil(
          Math.max(
            pacing.get(address.hostname)?.until ?? 0,
            pacing.get(waitHost)?.until ?? 0,
          ),
          signal,
        );
        try {
          const page = await options.readRendered(url, readOptions);
          answered(address.hostname);
          const responder = respondingHostOf(page.finalUrl, address.hostname);
          if (bareHost(responder) !== bareHost(address.hostname))
            answered(responder);
          return page;
        } catch (error) {
          signal.throwIfAborted();
          if (
            !(error instanceof DiscoveryPageReadError && error.status === 429)
          )
            throw error;
          const responder = respondingHostOf(error.finalUrl, address.hostname);
          const redirectedToOtherHost =
            bareHost(responder) !== bareHost(address.hostname);
          const pacingHost = redirectedToOtherHost
            ? responder
            : address.hostname;
          if (redirectedToOtherHost) answered(address.hostname);
          const paced = refused(pacingHost, 429, null);
          if (
            rateLimitRetries >= MAX_RATE_LIMIT_RETRIES ||
            paced.waitMs > MAX_RETRY_AFTER_WAIT_MS
          )
            throw new DiscoveryPageReadError(
              error.status,
              error.finalUrl ?? url,
              {
                rateLimited: true,
                retryAfterMs: paced.waitMs,
                pacingHost,
              },
            );
          rateLimitRetries++;
          waitHost = pacingHost;
        }
      }
    }
    const queueSignal = readOptions.signal ?? new AbortController().signal;
    let rateLimitRetries = 0;
    let pendingWaitUntil = 0;
    for (;;) {
      if (pendingWaitUntil > 0) {
        await waitUntil(pendingWaitUntil, queueSignal);
        pendingWaitUntil = 0;
      }
      const outcome = await queue.run(
        address.hostname,
        queueSignal,
        async () => {
          const idle = createConnectionIdleTimeout(
            readOptions.idleTimeoutMs ?? options.idleTimeoutMs ?? 15_000,
          );
          const signal = AbortSignal.any([idle.signal, queueSignal]);
          try {
            traceEvent("search_page_started", {
              url,
              rendered: false,
            });
            const response = await request(url, {
              method: readOptions.jsonQuery ? "POST" : "GET",
              signal,
              ...(readOptions.jsonQuery
                ? {
                    body: JSON.stringify(readOptions.jsonQuery),
                    redirect: "manual" as const,
                  }
                : {}),
              headers: {
                Accept:
                  "text/html, application/json, application/xml;q=0.9, */*;q=0.5",
                ...(readOptions.jsonQuery
                  ? { "Content-Type": "application/json" }
                  : {}),
              },
            });
            idle.progress();
            const finalUrl = response.url || url;
            const responderHost = respondingHostOf(
              response.url,
              address.hostname,
            );
            const redirectedToOtherHost =
              bareHost(responderHost) !== bareHost(address.hostname);
            const pacingHost = redirectedToOtherHost
              ? responderHost
              : address.hostname;
            traceEvent("search_page_fetched", {
              url,
              finalUrl,
              status: response.status,
            });
            const retry = response.headers.get("retry-after");
            if (
              response.status === 429 ||
              ((response.status === 408 || response.status >= 500) &&
                Number.isFinite(retryAfterAt(retry)))
            ) {
              if (redirectedToOtherHost) answered(address.hostname);
              const paced = refused(pacingHost, response.status, retry);
              await response.body?.cancel();
              if (readOptions.landingOnly && redirectedToOtherHost) {
                // The aggregator already answered with the off-site destination;
                // a 429 from that destination still establishes where the link led.
                return { page: { html: "", finalUrl } };
              }
              if (
                rateLimitRetries >= MAX_RATE_LIMIT_RETRIES ||
                paced.waitMs > MAX_RETRY_AFTER_WAIT_MS
              ) {
                throw new DiscoveryPageReadError(response.status, finalUrl, {
                  rateLimited: true,
                  retryAfterMs: paced.waitMs,
                  pacingHost,
                });
              }
              // The responding site asked us to wait. Release this active slot;
              // the queued read resumes after that host's cooldown.
              return {
                retryUntil: redirectedToOtherHost ? paced.until : 0,
              };
            }
            answered(address.hostname);
            if (redirectedToOtherHost) answered(responderHost);
            if (readOptions.landingOnly) {
              await response.body?.cancel();
              // A refusal from the requested site leaves the lookup unresolved.
              // A redirect to another site can establish the destination even
              // if that site refuses to serve the page.
              if (
                !response.ok &&
                (response.status === 404 ||
                  response.status === 410 ||
                  !redirectedToOtherHost)
              )
                throw new DiscoveryPageReadError(response.status, finalUrl);
              return { page: { html: "", finalUrl } };
            }
            if (!response.ok) {
              await response.body?.cancel();
              throw new DiscoveryPageReadError(response.status, finalUrl);
            }
            const reader = response.body?.getReader();
            const decoder = new TextDecoder();
            let html = "";
            if (reader) {
              const cancel = () => {
                void reader.cancel().catch(() => undefined);
              };
              signal.addEventListener("abort", cancel, { once: true });
              if (signal.aborted) cancel();
              try {
                for (;;) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  idle.progress();
                  html += decoder.decode(value, { stream: true });
                }
                html += decoder.decode();
              } finally {
                signal.removeEventListener("abort", cancel);
                reader.releaseLock();
              }
            }
            signal.throwIfAborted();
            return { page: { html, finalUrl } };
          } finally {
            idle.cleanup();
          }
        },
      );
      if (outcome.page) return outcome.page;
      rateLimitRetries++;
      pendingWaitUntil = outcome.retryUntil ?? 0;
    }
  };
}
