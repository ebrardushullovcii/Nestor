import type { DiscoveryRunResult, JobSource } from "@nestor/contracts";
import { DISCOVERY_BOT_CHECK_CHALLENGE_SELECTOR } from "../runtime/playwright-browser-runtime";
import type { AgentDiscoveryOptions } from "../shared/runtime-types";
import type { CompanionCdpPage } from "./companion-cdp-page";

import {
  runAgentDiscoveryOnHands,
  type DiscoveryPageApiReadResult,
} from "../runtime/discovery/discovery-on-hands";
import type { FrameWorld } from "./tab/tab-state";

const COMPANION_PAGE_API_TIMEOUT_MS = 30_000;

function hasIsolatedFrameEval(page: CompanionCdpPage): boolean {
  return (
    typeof page.active?.refreshFrames === "function" &&
    typeof page.active?.call === "function"
  );
}

async function resolveMainFrameWorld(
  page: CompanionCdpPage,
): Promise<FrameWorld> {
  const worlds = await page.active.refreshFrames();
  const main = worlds.find((world) => !world.parentId) ?? worlds[0];
  if (!main) throw new Error("The page frame is no longer available.");
  return main;
}

async function readCompanionRenderedDocument(
  page: CompanionCdpPage,
): Promise<{ url: string; html: string }> {
  const main = await resolveMainFrameWorld(page);
  const snapshot = await page.active.call<{ url: string; html: string }>(
    main,
    `function(){
      return {
        url: location.href,
        html: document.documentElement?.outerHTML ?? "",
      };
    }`,
  );
  return {
    url: snapshot.url || main.url || page.active.url,
    html: snapshot.html,
  };
}

async function detectCompanionChallengeElement(
  page: CompanionCdpPage,
): Promise<boolean> {
  const main = await resolveMainFrameWorld(page);
  return page.active.call<boolean>(
    main,
    `function(selector){
      return Boolean(document.querySelector(selector));
    }`,
    [DISCOVERY_BOT_CHECK_CHALLENGE_SELECTOR],
  );
}

async function readCompanionPageApi(
  page: CompanionCdpPage,
  url: string,
  signal?: AbortSignal,
): Promise<DiscoveryPageApiReadResult> {
  signal?.throwIfAborted();
  const main = await resolveMainFrameWorld(page);
  const request = page.active.call<DiscoveryPageApiReadResult>(
    main,
    `async function(targetUrl, timeoutMs){
      const response = await fetch(targetUrl, {
        method: "GET",
        credentials: "include",
        redirect: "manual",
        headers: { accept: "application/json, text/plain, text/html;q=0.8" },
        ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? { signal: AbortSignal.timeout(timeoutMs) }
          : {}),
      });
      if (response.type === "opaqueredirect") {
        return {
          body: "",
          ok: false,
          metadata: {
            url: targetUrl,
            status: 0,
            statusText: "Redirected (location unavailable from browser fetch)",
            contentType: null,
            redirectLocation: null,
          },
        };
      }
      const body = await response.text();
      return {
        body,
        ok: response.ok,
        metadata: {
          url: targetUrl,
          status: response.status,
          statusText: response.statusText,
          contentType: response.headers.get("content-type"),
          redirectLocation: response.headers.get("location"),
        },
      };
    }`,
    [url, COMPANION_PAGE_API_TIMEOUT_MS],
  );
  const settled = (async () => {
    try {
      return await request;
    } catch (error) {
      if (
        !signal?.aborted &&
        error instanceof Error &&
        /\bTimeoutError\b/u.test(error.message)
      ) {
        error.name = "TimeoutError";
      }
      throw error;
    }
  })();
  if (!signal) return settled;
  void settled.catch(() => undefined);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      const reason: unknown = signal.reason;
      reject(
        reason instanceof Error
          ? reason
          : new DOMException("Aborted", "AbortError"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([settled, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Runs interactive job-search agent discovery against an attached, navigated,
 * ready Companion CDP page without pretending to be a Playwright Page.
 *
 * The caller owns tab creation, initial navigation, pinning, lifecycle, and
 * parking/releasing the tab after this call returns.
 */
export async function runCompanionDiscovery(
  source: JobSource,
  options: AgentDiscoveryOptions,
  page: CompanionCdpPage,
): Promise<DiscoveryRunResult> {
  const supportsFrameEval = hasIsolatedFrameEval(page);
  return runAgentDiscoveryOnHands({
    source,
    options,
    mechanics: page.session,
    readParkedTabTitle: () => page.active?.title ?? null,
    ...(supportsFrameEval
      ? {
          readRenderedDocument: () => readCompanionRenderedDocument(page),
          readPageApi: (url, signal) => readCompanionPageApi(page, url, signal),
          hasChallengeElement: () => detectCompanionChallengeElement(page),
        }
      : {}),
  });
}
