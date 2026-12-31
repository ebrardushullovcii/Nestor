import type {
  ApplyClickFacts,
  SubmissionActionRequest,
} from "@nestor/contracts";

import type { Page, Request, Response } from "playwright";

import { hasUnboundedOrNoBody } from "./network-response-shape";
import { PAGE_CONNECTION_IDLE_MS } from "./browser-navigation";

import { rememberApplicationSubmitRequest } from "./upload-ledger/submit-requests";

import {
  activeSendRequests,
  canCarryAction,
  waitForEvidence,
  requestUrl,
  requestFacts,
  isFormMutation,
  readResponseText,
} from "./page-press/request-facts";
import { isSameFormSiteOrigin } from "./page-press/form-site";

const SEND_NETWORK_QUIET_MS = 500;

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
