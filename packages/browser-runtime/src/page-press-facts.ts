import type {
  ApplyClickFacts,
  SubmissionActionRequest,
} from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import type { Page, Request, Response } from "playwright";
import { readPageMutationResponseText } from "./mutation-response-body";
import { rememberApplicationSubmitRequest } from "./attachment-upload-ledger";
import { withPageConnectionLiveness } from "./browser-navigation";

const SEND_NETWORK_QUIET_MS = 1_000;

/** Observe a press without deciding what it means or changing its execution. */
export function watchPagePress(
  page: Page,
  options?: { applicationSend: boolean },
): { finish: () => Promise<ApplyClickFacts> } {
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
  const responseReads: Promise<void>[] = [];
  // A page may have to finish a challenge request before it starts the form
  // POST. Keep observing through that activity, then wait for a quiet window.
  const inFlight = new Set<Request>();
  let networkChanged = () => {};
  const readResponse = async (
    entry: SubmissionActionRequest,
    response: Response | null,
  ) => {
    if (!response) return;
    entry.status = response.status();
    if (entry.status >= 400)
      entry.responseText = String(
        traceSafe(await readPageMutationResponseText(page, response)),
      );
  };
  const onRequest = (request: Request) => {
    try {
      const url = new URL(request.url());
      const method = request.method();
      const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
      if (options?.applicationSend) {
        if (mutation) rememberApplicationSubmitRequest(request);
        if (
          mutation ||
          ["fetch", "xhr", "document"].includes(request.resourceType())
        ) {
          inFlight.add(request);
          networkChanged();
        }
      }
      const entry: SubmissionActionRequest = {
        method,
        host: url.host,
        path: String(traceSafe(url.origin + url.pathname)).slice(
          url.origin.length,
        ),
        status: null,
        failure: null,
        finalSubmit: false,
      };
      requests.push(entry);
      byRequest.set(request, entry);
      // A fetch may answer after the click settles. Keep that request's answer
      // in the result too; response headers alone do not include its reason.
      if (mutation)
        responseReads.push(
          request
            .response()
            .then((response) => readResponse(entry, response))
            .catch(() => {
              /* An unreadable response has only its status/failure. */
            }),
        );
    } catch {
      /* A non-URL request has no host/path to report. */
    }
  };
  const onResponse = (response: Response) => {
    const entry = byRequest.get(response.request());
    if (!entry) return;
    entry.status = response.status();
  };
  const onFailure = (request: Request) => {
    const entry = byRequest.get(request);
    if (entry) entry.failure = request.failure()?.errorText ?? "failed";
  };
  const onFinished = (request: Request) => {
    if (inFlight.delete(request)) networkChanged();
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onFailure);
  if (options?.applicationSend) {
    page.on("requestfinished", onFinished);
    page.on("requestfailed", onFinished);
  }
  return {
    finish: async () => {
      try {
        if (options?.applicationSend) {
          let stopWaiting = () => {};
          await withPageConnectionLiveness(
            page,
            (signal) =>
              new Promise<void>((resolve) => {
                let timer: ReturnType<typeof setTimeout> | undefined;
                const stop = () => {
                  clearTimeout(timer);
                  signal.removeEventListener("abort", stop);
                  networkChanged = () => {};
                  resolve();
                };
                stopWaiting = stop;
                networkChanged = () => {
                  clearTimeout(timer);
                  if (inFlight.size === 0)
                    timer = setTimeout(stop, SEND_NETWORK_QUIET_MS);
                };
                signal.addEventListener("abort", stop, { once: true });
                networkChanged();
              }),
          )
            .catch(() => undefined)
            .finally(() => stopWaiting());
        }
      } finally {
        page.off("request", onRequest);
        if (options?.applicationSend) {
          page.off("requestfinished", onFinished);
          page.off("requestfailed", onFinished);
        }
      }
      try {
        if (responseReads.length)
          await withPageConnectionLiveness(page, () =>
            Promise.all(responseReads),
          ).catch(() => undefined);
      } finally {
        page.off("response", onResponse);
        page.off("requestfailed", onFailure);
      }
      const pageAfter = readPage();
      return {
        pageBefore,
        pageAfter,
        urlChanged:
          pageBefore.origin !== pageAfter.origin ||
          pageBefore.safePath !== pageAfter.safePath,
        requestsAfterClick: requests,
      };
    },
  };
}
