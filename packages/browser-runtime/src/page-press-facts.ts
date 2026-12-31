import type {
  ApplyClickFacts,
  SubmissionActionRequest,
  SubmissionFieldAction,
} from "@nestor/contracts";
import {
  createResponseTextCompactor,
  traceSafe,
  type HtmlElementLike,
  type HtmlTextLike,
} from "@nestor/core/run-trace";
import {
  defaultTreeAdapter,
  parse,
  type DefaultTreeAdapterTypes,
} from "parse5";
import type { Page, Request, Response } from "playwright";
import { readPageMutationResponseText } from "./mutation-response-body";

import { hasUnboundedOrNoBody } from "./network-response-shape";
import { PAGE_CONNECTION_IDLE_MS } from "./browser-navigation";
import {
  isAnalyticsEventBody,
  isGraphQlReadBody,
  isTelemetryRequestUrl,
} from "./application-read-request-policy";
import { rememberApplicationSubmitRequest } from "./upload-ledger/submit-requests";

export const { compactResponseText } = createResponseTextCompactor({
  parse,
  isElementNode: (node): node is HtmlElementLike =>
    defaultTreeAdapter.isElementNode(node as DefaultTreeAdapterTypes.Node),
  isTextNode: (node): node is HtmlTextLike =>
    defaultTreeAdapter.isTextNode(node as DefaultTreeAdapterTypes.Node),
});

const SEND_NETWORK_QUIET_MS = 500;
// The live press owns its responses until finish. The form watcher can still
// report an answer arriving afterwards, even for a request the press started.
const activeSendRequests = new WeakSet<Request>();

function canCarryAction(request: Request): boolean {
  return ["fetch", "xhr", "document", "other"].includes(request.resourceType());
}

/** Keep whatever evidence arrived before the window ended or the person stopped. */
async function waitForEvidence(
  page: Page,
  ready: Promise<unknown>,
  waitMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted || page.isClosed?.()) return;
  let end!: () => void;
  const stopped = new Promise<void>((resolve) => {
    end = resolve;
  });
  const timer = setTimeout(end, waitMs);
  page.on("close", end);
  page.on("crash", end);
  signal?.addEventListener("abort", end, { once: true });
  try {
    await Promise.race([ready, stopped]);
  } finally {
    clearTimeout(timer);
    page.off("close", end);
    page.off("crash", end);
    signal?.removeEventListener("abort", end);
  }
}

function requestUrl(request: Request): URL | null {
  const url = URL.parse(request.url());
  return url?.host && (url.protocol === "http:" || url.protocol === "https:")
    ? url
    : null;
}

function requestFacts(request: Request, url: URL): SubmissionActionRequest {
  return {
    method: request.method(),
    host: url.host,
    path: String(traceSafe(url.origin + url.pathname)).slice(url.origin.length),
    status: null,
    failure: null,
    finalSubmit: false,
  };
}

function requestBodyText(request: Request): string | null {
  try {
    return request.postData?.() ?? null;
  } catch {
    return null;
  }
}

function isFormMutation(request: Request, url: URL): boolean {
  if (!["POST", "PUT", "PATCH"].includes(request.method())) return false;
  if (isTelemetryRequestUrl(url.href)) return false;
  const body = requestBodyText(request);
  return !isGraphQlReadBody(body) && !isAnalyticsEventBody(body);
}

async function readResponseText(page: Page, response: Response) {
  const header = response.headers()["content-type"];
  const body = await readPageMutationResponseText(page, response);
  return compactResponseText(body, header);
}

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.jp",
  "co.kr",
  "co.in",
  "com.br",
  "com.mx",
  "com.sg",
  "com.hk",
  "co.za",
  "co.il",
  "com.tr",
  // Multi-tenant hosting platforms (PSL private suffixes) where sibling
  // subdomains belong to separate tenants and must never cross-match.
  "github.io",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "vercel.app",
  "netlify.app",
  "herokuapp.com",
  "appspot.com",
  "web.app",
  "firebaseapp.com",
  "azurewebsites.net",
  "cloudfront.net",
  "amazonaws.com",
  "onrender.com",
  "fly.dev",
  "railway.app",
  "notion.site",
  "webflow.io",
  "wixsite.com",
  "wordpress.com",
  "blogspot.com",
  "myshopify.com",
  "replit.app",
  "framer.website",
]);

function registrableSiteKey(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.+$/u, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^[\d.]+$/u.test(host) ||
    host.includes(":")
  ) {
    return null;
  }
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const lastTwo = labels.slice(-2).join(".");
  if (labels.length >= 3 && MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

/**
 * True when a form mutation targets the same origin or a sibling subdomain of
 * the same registrable site (e.g. a hosted job board submitting to its sibling
 * API/boards host). Localhost and IP hosts require an exact origin match so
 * isolated local servers on different ports never cross-match.
 */
export function isSameFormSiteOrigin(
  request: URL,
  expectedOrigin: string | null | undefined,
): boolean {
  if (!expectedOrigin) return false;
  if (request.origin === expectedOrigin) return true;
  const expected = URL.parse(expectedOrigin);
  if (!expected) return false;
  if (request.protocol !== expected.protocol) return false;
  const requestSite = registrableSiteKey(request.hostname);
  const expectedSite = registrableSiteKey(expected.hostname);
  return Boolean(requestSite && expectedSite && requestSite === expectedSite);
}

/** Continue observing the form's own requests between presses and tool calls. */
export function watchFormMutations(
  page: Page,
  origin: string,
  isCurrent: () => boolean,
  fieldAction?: () => SubmissionFieldAction | undefined,
) {
  const pending = new Map<SubmissionActionRequest, Promise<void>>();
  const formRequests = new WeakMap<Request, SubmissionActionRequest>();
  const onRequest = (request: Request) => {
    const url = requestUrl(request);
    if (
      !url ||
      !isSameFormSiteOrigin(url, origin) ||
      !["POST", "PUT", "PATCH", "DELETE"].includes(request.method()) ||
      !canCarryAction(request) ||
      !isCurrent()
    )
      return;
    const entry = requestFacts(request, url);
    const action = fieldAction?.();
    if (action) entry.sourceAction = action;
    formRequests.set(request, entry);
  };
  const onResponse = (response: Response) => {
    const request = response.request();
    const entry = formRequests.get(request);
    // The original click observer already accounts for requests it marked.
    // Mark a later response before a fresh page read can use it as upload evidence.
    if (!entry || activeSendRequests.has(request)) return;
    const status = response.status();
    const skipBody = hasUnboundedOrNoBody(
      status,
      response.headers()["content-type"],
    );
    if (
      (!skipBody || status === 204 || status === 205) &&
      !entry.sourceAction &&
      isFormMutation(request, new URL(request.url()))
    ) {
      rememberApplicationSubmitRequest(request);
      entry.finalSubmit = true;
    }
    entry.status = status;
    if (skipBody) {
      pending.set(entry, Promise.resolve());
      return;
    }
    pending.set(
      entry,
      readResponseText(page, response)
        .then((text) => {
          if (text !== undefined) entry.responseText = text;
        })
        .catch(() => {
          // An unreadable response still has an observed status.
        }),
    );
  };
  const stop = () => {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("close", stop);
  };
  if (!page.isClosed()) {
    page.on("request", onRequest);
    page.on("response", onResponse);
    page.on("close", stop);
  }
  return {
    stop,
    flush: async (signal?: AbortSignal): Promise<SubmissionActionRequest[]> => {
      const batch = [...pending];
      pending.clear();
      if (batch.length && !page.isClosed())
        await waitForEvidence(
          page,
          Promise.all(batch.map(([, read]) => read)),
          PAGE_CONNECTION_IDLE_MS,
          signal,
        );
      return batch.map(([entry]) => ({ ...entry }));
    },
  };
}

/** Observe a press without deciding what it means or changing its execution. */
export function watchPagePress(
  page: Page,
  options?: { applicationSend: boolean; applicationOrigin?: string },
): { finish: (signal?: AbortSignal) => Promise<ApplyClickFacts> } {
  const readPage = () => {
    try {
      const url = new URL(page.url());
      return { origin: url.origin, safePath: url.pathname };
    } catch {
      return { origin: null, safePath: null };
    }
  };
  const pageBefore = readPage();
  const requests: SubmissionActionRequest[] = [];
  const byRequest = new Map<Request, SubmissionActionRequest>();
  const sendMutations = new Set<SubmissionActionRequest>();
  const inFlight = new Set<Request>();
  const readingError = new Set<Request>();
  let changed = () => {};
  const openingRequests = new Set<Request>();
  let openingUntil = Infinity;
  let followupsUntil = Infinity;
  const complete = (request: Request) => {
    if (openingRequests.delete(request))
      followupsUntil = Date.now() + SEND_NETWORK_QUIET_MS;
    if (inFlight.delete(request)) changed();
  };
  const onRequest = (request: Request) => {
    const url = requestUrl(request);
    if (!url) return;
    const entry = requestFacts(request, url);
    requests.push(entry);
    byRequest.set(request, entry);
    if (!canCarryAction(request)) return;
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(entry.method);
    if (options?.applicationSend && mutation) {
      activeSendRequests.add(request);
      rememberApplicationSubmitRequest(request);
      if (
        isSameFormSiteOrigin(
          url,
          options.applicationOrigin ?? pageBefore.origin,
        ) &&
        isFormMutation(request, url)
      )
        sendMutations.add(entry);
    }
    // Requests from the press can unlock a follow-up POST. Give those
    // initial requests a quiet window after completion. Later polls and
    // their replies cannot keep opening new observation windows.
    const now = Date.now();
    const opening = options?.applicationSend && now < openingUntil;
    if (opening) openingRequests.add(request);
    if (
      opening ||
      (mutation && (openingRequests.size > 0 || now < followupsUntil))
    ) {
      inFlight.add(request);
      changed();
    }
  };
  const onResponse = (response: Response) => {
    const request = response.request();
    const entry = byRequest.get(request);
    if (!entry) return;
    const status = response.status();
    entry.status = status;
    if (!canCarryAction(request)) return;
    if (hasUnboundedOrNoBody(status, response.headers()["content-type"])) {
      if (status !== 204 && status !== 205) sendMutations.delete(entry);
      complete(request);
    } else if (
      status >= 400 &&
      !["GET", "HEAD", "OPTIONS"].includes(entry.method)
    ) {
      readingError.add(request);
      void readResponseText(page, response)
        .then(
          (text) => {
            if (text !== undefined) entry.responseText = text;
          },
          () => {
            /* Only the status is known. */
          },
        )
        .finally(() => {
          readingError.delete(request);
          complete(request);
        });
    } else if (!options?.applicationSend) {
      complete(request);
    }
  };
  const onFailure = (request: Request) => {
    const entry = byRequest.get(request);
    if (entry) entry.failure = request.failure()?.errorText ?? "failed";
    complete(request);
  };
  const onFinished = (request: Request) => {
    if (!readingError.has(request)) complete(request);
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onFailure);
  page.on("requestfinished", onFinished);
  return {
    finish: async (signal) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const send = options?.applicationSend;
      openingUntil = followupsUntil = Date.now() + SEND_NETWORK_QUIET_MS;
      // An ordinary click only collects outstanding writes already observed.
      if (!send) page.off("request", onRequest);
      try {
        if (send || inFlight.size) {
          const settled = new Promise<void>((resolve) => {
            changed = () => {
              clearTimeout(timer);
              if (inFlight.size) return;
              if (send)
                timer = setTimeout(
                  resolve,
                  Math.max(0, followupsUntil - Date.now()),
                );
              else resolve();
            };
            changed();
          });
          await waitForEvidence(
            page,
            settled,
            send ? PAGE_CONNECTION_IDLE_MS : SEND_NETWORK_QUIET_MS,
            signal,
          );
        }
      } finally {
        clearTimeout(timer);
        changed = () => {};
        page.off("request", onRequest);
        page.off("response", onResponse);
        page.off("requestfailed", onFailure);
        page.off("requestfinished", onFinished);
        if (send)
          for (const request of byRequest.keys())
            activeSendRequests.delete(request);
      }
      const pageAfter = readPage();
      for (const entry of sendMutations)
        entry.finalSubmit = entry.status !== null && entry.failure === null;
      return {
        pageBefore,
        pageAfter,
        urlChanged:
          pageBefore.origin !== pageAfter.origin ||
          pageBefore.safePath !== pageAfter.safePath,
        requestsAfterClick: requests.map((entry) => ({ ...entry })),
      };
    },
  };
}
