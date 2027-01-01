import { createHash } from "node:crypto";
import type { Page, Request, Response } from "playwright";
import { installMutationResponseBodyObserver } from "../../requests/mutation-response-body";
import {
  type UploadRecord,
  ledgers,
  mainFrameNavEpoch,
  notifyUploadActivity,
  given,
  order,
} from "./ledger-state";
import {
  fileNamesIn,
  track,
  tokensIn,
  isMainFrameDocumentNavigation,
  observeRequestFiles,
} from "./request-files";
import { attachmentUploadOutcome } from "./evidence";
import {
  inspectPageMutationResponse,
  readPageMutationResponseText,
} from "../../requests/mutation-response/read-body";

async function settle(page: Page, record: UploadRecord, response: Response) {
  // Ordered by when the answer arrived, not by when its body was read.
  record.completedAt = ++order.answered;
  record.httpStatus = response.status();
  // A raw body can identify the selected file without modifying the request.
  const request = response.request();
  const raw = request.postDataBuffer();
  const selected = [...(given.get(page)?.values() ?? [])];
  if (raw?.length) {
    const sha256 = createHash("sha256").update(raw).digest("hex");
    const exact = selected.filter(
      (file) => file.size === raw.length && file.sha256 === sha256,
    );
    if (exact.length === 1) {
      record.identity = exact[0]!;
      record.carriesFile = true;
    }
  }
  await observeRequestFiles(page, record, request);
  const contentType = (response.headers()["content-type"] ?? "").toLowerCase();
  if (
    record.httpStatus >= 200 &&
    record.httpStatus < 300 &&
    contentType.includes("text/html") &&
    isMainFrameDocumentNavigation(page, request)
  ) {
    // Classic multipart/form document navigations (e.g. POST -> 302 -> GET
    // next-step HTML) return full webpage chrome/legal copy rather than an API
    // verdict. Leave the network verdict unconfirmed so live DOM evidence and
    // wizard-step progression govern retention truthfully without false rejections.
    record.status = "unconfirmed";
    return;
  }
  const { judgment, body } = await inspectPageMutationResponse(page, response);
  if (judgment === "refused") {
    if (!record.carriesFile) {
      if (body !== null && body !== undefined) {
        record.refusalBody = body;
      } else if (record.httpStatus >= 400) {
        const rawText = await readPageMutationResponseText(
          page,
          response,
        ).catch(() => null);
        const trimmed = rawText?.trim();
        if (trimmed) {
          try {
            record.refusalBody = JSON.parse(trimmed);
          } catch {
            record.refusalBody = trimmed;
          }
        }
      }
    }
    // A later wizard step can reject a different field. Publish the
    // outcome together with the response body, never a partial rejection.
    record.status = "rejected";
    return;
  }
  if (record.carriesFile && judgment !== "accepted") {
    record.status = "unconfirmed";
    return;
  }
  // A mention that was not refused proves nothing, but may hand out the key
  // a later carrier goes to.
  record.status = "accepted";
  record.tokens = tokensIn(body);
}

/** Starts listening once per page; later calls are no-ops. */
export function watchAttachmentUploads(page: Page): void {
  // A page stand-in without events (a test double) has no requests to hear.
  if (ledgers.has(page) || typeof page.on !== "function") return;
  const records: UploadRecord[] = [];
  ledgers.set(page, records);
  mainFrameNavEpoch.set(page, 0);
  page.on("framenavigated", (frame) => {
    try {
      if (typeof page.mainFrame === "function" && frame === page.mainFrame()) {
        mainFrameNavEpoch.set(page, (mainFrameNavEpoch.get(page) ?? 0) + 1);
      }
    } catch {
      // Ignore closed/mocked frames.
    }
  });
  if (typeof page.addInitScript === "function")
    void page
      .addInitScript(installMutationResponseBodyObserver)
      .catch(() => undefined);
  for (const frame of page.frames?.() ?? [])
    void frame
      .evaluate(installMutationResponseBodyObserver)
      .catch(() => undefined);
  const tracked = new WeakMap<Request, UploadRecord>();
  page.on("request", (request) => {
    try {
      // A redirect continues the same request; its final answer decides.
      // Already named by its upload permit.
      if (tracked.has(request)) return;
      const from = request.redirectedFrom();
      const followed = from ? tracked.get(from) : undefined;
      // Search pages have no selected attachment. Only watch their actual
      // multipart uploads; ordinary POST traffic cannot be evidence for a file
      // that was never selected. Once a file is selected, retain its entire
      // request chain, including presign/register requests without file bytes.
      const body = request.postDataBuffer();
      const hasFile =
        request.headers()["content-type"]?.includes("multipart/form-data") ||
        (body && fileNamesIn(body).length > 0);
      if (!followed && !given.get(page)?.size && !hasFile) return;
      const record = followed ?? track(records, request);
      if (record) {
        record.request = request;
        const raw = request.postDataBuffer();
        if (raw?.length) {
          const sha256 = createHash("sha256").update(raw).digest("hex");
          const exact = [...(given.get(page)?.values() ?? [])].filter(
            (file) => file.size === raw.length && file.sha256 === sha256,
          );
          if (exact.length === 1) {
            record.identity = exact[0]!;
            record.carriesFile = true;
          }
        } else if (
          !followed &&
          request.method() === "POST" &&
          (request.headers()["content-type"] ?? "")
            .toLowerCase()
            .includes("multipart/form-data") &&
          isMainFrameDocumentNavigation(page, request)
        ) {
          // Chromium omits postDataBuffer() for native multipart <form> file
          // uploads. When exactly one file was placed during the current
          // main-frame navigation epoch and has not already been accepted by an
          // async upload carrier, correlate this document POST with that file so
          // genuine 4xx/5xx rejections still reject while 2xx PRG HTML avoids
          // false refusals and never downgrades an already-accepted async upload.
          const currentEpoch = mainFrameNavEpoch.get(page) ?? 0;
          const sameEpochSelected = [
            ...(given.get(page)?.values() ?? []),
          ].filter((file) => (file.navigationEpoch ?? 0) === currentEpoch);
          if (sameEpochSelected.length === 1) {
            const only = sameEpochSelected[0]!;
            if (attachmentUploadOutcome(page, only) !== "accepted") {
              record.names = [only.name.toLowerCase()];
              record.size = only.size;
              record.carriesFile = true;
            }
          }
        }
        tracked.set(request, record);
        notifyUploadActivity(page);
        void observeRequestFiles(page, record, request).finally(() => {
          notifyUploadActivity(page);
        });
      }
    } catch {
      // An unreadable body is not an upload this ledger can judge.
    }
  });
  page.on("response", (response) => {
    const record = tracked.get(response.request());
    const status = response.status();
    if (!record || (status >= 300 && status < 400)) return;
    void settle(page, record, response)
      .catch(() => {
        record.status = "unconfirmed";
      })
      .finally(() => {
        notifyUploadActivity(page);
      });
  });
  page.on("requestfailed", (request) => {
    const record = tracked.get(request);
    // Chromium reports a 204 to a cross-origin upload (S3's default answer
    // to a presigned POST) as failed right after its response arrives: the
    // server has already answered, and its answer stands.
    if (!record || record.completedAt !== null) return;
    // Held back by Nestor's own fence, not refused by the site: a file it
    // held back is not attached. A held-back autosave says nothing.
    const errorText = request.failure()?.errorText ?? "";
    record.blocked = /BLOCKED_BY_CLIENT/iu.test(errorText);
    record.aborted = /ERR_ABORTED/iu.test(errorText);
    record.status = "rejected";
    record.completedAt = ++order.answered;
    notifyUploadActivity(page);
  });
}
