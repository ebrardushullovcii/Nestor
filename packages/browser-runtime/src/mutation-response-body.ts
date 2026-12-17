import { getPrepareOnlyRequestPermit } from "./playwright-application-flow";
import type { Page, Request as PageRequest, Response } from "playwright";
import { hasUnboundedOrNoBody } from "./network-response-shape";
import { inspectMutationResponse } from "./mutation-response";

interface ObservedMutationResponse {
  method: string;
  url: string;
  bodyKey: string;
  startedAt: number;
  status: number | null;
  text: string | null;
  claimedBy?: string;
}

/** Response bodies in Electron can be readable in the page before CDP finishes. */
export function installMutationResponseBodyObserver(): void {
  const target = window as unknown as Record<string, unknown>;
  if (target.__nestorMutationResponses) return;
  const entries: ObservedMutationResponse[] = [];
  target.__nestorMutationResponses = entries;
  const bodyKeyOf = (body: unknown): string | null => {
    const text =
      typeof body === "string"
        ? body
        : body instanceof URLSearchParams
          ? body.toString()
          : null;
    if (text !== null) return `text:${text}`;
    if (body instanceof FormData) {
      const files = [...body]
        .filter(
          (entry): entry is [string, File] => typeof entry[1] !== "string",
        )
        .map(([field, file]) => [field, file.name, file.size]);
      return JSON.stringify(
        files.length ? ["files", files] : ["fields", [...body]],
      );
    }
    if (body instanceof File)
      return JSON.stringify(["files", [["", body.name, body.size]]]);
    if (body instanceof Blob) return `bytes:${body.size}`;
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body))
      return `bytes:${body.byteLength}`;
    return null;
  };
  const pushEntry = (
    method: string,
    url: string,
    bodyKey: string,
  ): ObservedMutationResponse | null => {
    // Resolved as the browser resolves it (a blank frame takes the base of
    // the page that made it); an address it cannot read is not observed,
    // and never breaks the page's own request.
    let address: string;
    try {
      address = new URL(url, document.baseURI || location.href).href;
    } catch {
      return null;
    }
    const entry: ObservedMutationResponse = {
      method,
      url: address,
      bodyKey,
      startedAt: Date.now(),
      status: null,
      text: null,
    };
    entries.push(entry);
    return entry;
  };
  const start = (method: string, url: string, body: unknown) => {
    if (!/^(?:POST|PUT|PATCH)$/u.test(method)) return null;
    const bodyKey = bodyKeyOf(body);
    if (bodyKey === null) return null;
    return pushEntry(method, url, bodyKey);
  };
  const fetch = window.fetch.bind(window);
  window.fetch = async (resource, init) => {
    const request = resource instanceof Request ? resource : null;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const url =
      resource instanceof Request
        ? resource.url
        : typeof resource === "string"
          ? resource
          : resource.href;
    let entry = start(method, url, init?.body);
    let requestBodyPending: Promise<void> | null = null;
    if (
      !entry &&
      request &&
      init?.body === undefined &&
      /^(?:POST|PUT|PATCH)$/u.test(method) &&
      request.body !== null
    ) {
      let cloned: Request | null = null;
      try {
        cloned = request.clone();
      } catch {
        cloned = null;
      }
      if (cloned) {
        entry = pushEntry(method, url, "__pending_request_body__");
        if (entry) {
          const targetEntry = entry;
          const reqCopy = cloned;
          const reqType = (reqCopy.headers.get("content-type") ?? "").toLowerCase();
          requestBodyPending = reqType.includes("multipart/form-data")
            ? reqCopy
                .formData()
                .then((form) => {
                  targetEntry.bodyKey =
                    bodyKeyOf(form) ?? "__unreadable_request_body__";
                })
                .catch(() => {
                  targetEntry.bodyKey = "__unreadable_request_body__";
                })
            : reqCopy
                .arrayBuffer()
                .then((buffer) => {
                  targetEntry.bodyKey = `bytes:${buffer.byteLength}`;
                })
                .catch(() => {
                  targetEntry.bodyKey = "__unreadable_request_body__";
                });
        }
      }
    }
    const response = await fetch(resource, init);
    if (entry) {
      if (requestBodyPending) await requestBodyPending;
      entry.status = response.status;
      // This function is installed directly in the page. Cloning an open
      // stream tees it forever even when our Node-side observation ends.
      const type = response.headers
        .get("content-type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
      if (
        !response.body ||
        type === "text/event-stream" ||
        type === "multipart/x-mixed-replace"
      )
        return response;
      const copy = response.clone();
      void (async () => {
        const reader = copy.body?.getReader();
        if (!reader) return;
        const decoder = new TextDecoder();
        let text = "";
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) {
              entry.text = text + decoder.decode();
              return;
            }
            text += decoder.decode(chunk.value, { stream: true });
          }
        } catch {
          /* An unreadable body stays unconfirmed. */
        }
      })();
    }
    return response;
  };
  const open = Reflect.get(XMLHttpRequest.prototype, "open");
  const send = Reflect.get(XMLHttpRequest.prototype, "send");
  const requests = new WeakMap<
    XMLHttpRequest,
    { method: string; url: string }
  >();
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async = true,
    username?: string | null,
    password?: string | null,
  ): void {
    requests.set(this, { method: method.toUpperCase(), url: String(url) });
    Reflect.apply(open, this, [method, url, async, username, password]);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const request = requests.get(this);
    const entry = request ? start(request.method, request.url, body) : null;
    if (entry)
      this.addEventListener(
        "load",
        () => {
          entry.status = this.status;
          try {
            const text =
              this.responseType === "json"
                ? JSON.stringify(this.response)
                : this.responseType === "" || this.responseType === "text"
                  ? this.responseText
                  : null;
            if (text !== null) entry.text = text;
          } catch {
            /* An unreadable body stays unconfirmed. */
          }
        },
        { once: true },
      );
    return send.call(this, body);
  };
}

const requestTokens = new WeakMap<Response, string>();
interface PrimaryConsumedReceipt {
  id: string;
  method: string;
  url: string;
  status: number;
  text: string;
  resolvedAt: number;
}
const primaryConsumedReceipts = new WeakMap<Page, PrimaryConsumedReceipt[]>();
const MAX_PRIMARY_RECEIPTS_PER_PAGE = 64;

function recordPrimaryConsumedReceipt(
  page: Page,
  receipt: PrimaryConsumedReceipt,
): void {
  let list = primaryConsumedReceipts.get(page);
  if (!list) {
    list = [];
    primaryConsumedReceipts.set(page, list);
  }
  list.push(receipt);
  if (list.length > MAX_PRIMARY_RECEIPTS_PER_PAGE) {
    list.splice(0, list.length - MAX_PRIMARY_RECEIPTS_PER_PAGE);
  }
}

function getPrimaryConsumedReceipts(
  page: Page,
  method: string,
  url: string,
): PrimaryConsumedReceipt[] {
  const list = primaryConsumedReceipts.get(page);
  if (!list?.length) return [];
  const cutoff = Date.now() - 15_000;
  return list.filter(
    (item) =>
      item.method === method && item.url === url && item.resolvedAt >= cutoff,
  );
}

async function requestBodyKeys(request: PageRequest): Promise<string[]> {
  const bytes = request.postDataBuffer();
  if (!bytes) return [];
  const keys = [`bytes:${bytes.byteLength}`];
  const contentType = request.headers()["content-type"] ?? "";
  if (/\bmultipart\/form-data\b/iu.test(contentType)) {
    try {
      const form = await new Request("http://localhost/", {
        method: "POST",
        headers: { "content-type": contentType },
        body: new Uint8Array(bytes),
      }).formData();
      const files = [...form]
        .filter(
          (entry): entry is [string, File] => typeof entry[1] !== "string",
        )
        .map(([field, file]) => [field, file.name, file.size]);
      keys.push(
        JSON.stringify(files.length ? ["files", files] : ["fields", [...form]]),
      );
    } catch {
      return [];
    }
  } else {
    const text = request.postData();
    if (text !== null) keys.push(`text:${text}`);
  }
  return keys;
}

/** Only a unique exact request observed on its own frame can supply a fallback body. */
export async function readPageMutationResponseText(
  page: Page,
  response: Response,
) {
  if (
    hasUnboundedOrNoBody(response.status(), response.headers()["content-type"])
  )
    throw new Error("No finite response body");
  let token = requestTokens.get(response);
  if (!token) {
    token = `${Date.now()}-${Math.random()}`;
    requestTokens.set(response, token);
  }
  const request = response.request();
  let settled = false;
  let primaryFailed = false;
  let cancelSleep: (() => void) | null = null;
  let triggerFallbackNow: (() => void) | null = null;
  let fallbackDelayTimer: ReturnType<typeof setTimeout> | null = null;
  const finish = () => {
    settled = true;
    if (fallbackDelayTimer !== null) {
      clearTimeout(fallbackDelayTimer);
      fallbackDelayTimer = null;
    }
    triggerFallbackNow = null;
    const cancel = cancelSleep;
    cancelSleep = null;
    cancel?.();
  };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (settled) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        cancelSleep = null;
        resolve();
      }, ms);
      cancelSleep = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const primary = response.text().then(
    (text) => {
      recordPrimaryConsumedReceipt(page, {
        id: token,
        method: request.method(),
        url: request.url(),
        status: response.status(),
        text,
        resolvedAt: Date.now(),
      });
      finish();
      return text;
    },
    (error) => {
      primaryFailed = true;
      triggerFallbackNow?.();
      throw error;
    },
  );

  const fallback = async (): Promise<string> => {
    const headers =
      typeof request.headers === "function" ? request.headers() : {};
    const contentType = (headers["content-type"] ?? "").toLowerCase();
    const contentLength = Number(headers["content-length"] ?? "0");
    const hasUploadBodyHeader =
      contentType.includes("multipart/form-data") ||
      (contentType.length > 0 &&
        !contentType.includes("json") &&
        !contentType.includes("x-www-form-urlencoded") &&
        !contentType.startsWith("text/")) ||
      (Number.isFinite(contentLength) && contentLength > 0);
    const rawBuffer =
      typeof request.postDataBuffer === "function"
        ? request.postDataBuffer()
        : null;
    const opaqueUpload =
      rawBuffer === null &&
      /^(?:POST|PUT|PATCH)$/u.test(request.method()) &&
      hasUploadBodyHeader;
    if (rawBuffer === null && !opaqueUpload) throw Error("Opaque request body");
    if (typeof request.frame !== "function") throw Error("Missing frame");
    const frame = request.frame();
    if (frame.page() !== page) throw Error("Wrong page");

    // Give native CDP response.text() a tiny 2ms head start (and wake
    // immediately on navigation or CDP rejection) so fast 200 responses execute
    // zero frame.evaluate calls while navigation-evicted receipts are captured
    // before the frame context is destroyed.
    if (!settled && !primaryFailed) {
      await new Promise<void>((resolve) => {
        let woke = false;
        const wake = () => {
          if (woke) return;
          woke = true;
          if (fallbackDelayTimer !== null) {
            clearTimeout(fallbackDelayTimer);
            fallbackDelayTimer = null;
          }
          if (typeof page.off === "function") {
            page.off("framenavigated", wake);
          }
          triggerFallbackNow = null;
          if (cancelSleep === wake) cancelSleep = null;
          resolve();
        };
        triggerFallbackNow = wake;
        cancelSleep = wake;
        if (typeof page.on === "function") {
          page.on("framenavigated", wake);
        }
        fallbackDelayTimer = setTimeout(wake, 5);
      });
    }
    if (settled) throw Error("Primary response already read");
    const bodyKeys = await requestBodyKeys(request);
    if (settled) throw Error("Primary response already read");
    if (!bodyKeys.length && !opaqueUpload) throw Error("Opaque request body");
    for (let attempt = 0; attempt < 15; attempt += 1) {
      if (settled) throw Error("Primary response already read");
      const consumedReceipts = getPrimaryConsumedReceipts(
        page,
        request.method(),
        request.url(),
      );
      const result = await frame.evaluate(
        (input) => {
          const entries = (window as unknown as Record<string, unknown>)
            .__nestorMutationResponses as
            | ObservedMutationResponse[]
            | undefined;
          if (!entries?.length) return null;
          // Retire observer entries already delivered via CDP response.text()
          // so a later request to the same URL can never inherit an earlier
          // request's receipt.
          for (const receipt of input.consumedReceipts) {
            const retiredKey = `primary:${receipt.id}`;
            if (entries.some((entry) => entry.claimedBy === retiredKey)) {
              continue;
            }
            const candidate = entries.find(
              (entry) =>
                !entry.claimedBy &&
                entry.method === receipt.method &&
                entry.url === receipt.url &&
                entry.status === receipt.status &&
                entry.text === receipt.text &&
                Date.now() - entry.startedAt < 15_000,
            );
            if (candidate) {
              candidate.claimedBy = retiredKey;
            }
          }
          const matches = entries.filter(
            (entry) =>
              (!entry.claimedBy || entry.claimedBy === input.token) &&
              entry.method === input.method &&
              entry.url === input.url &&
              (input.bodyKeys.length > 0
                ? input.bodyKeys.includes(entry.bodyKey)
                : (entry.bodyKey.startsWith('["files",') ||
                    entry.bodyKey.startsWith("bytes:")) &&
                  (entry.status === null || entry.status === input.status)) &&
              Date.now() - entry.startedAt < 15_000,
          );
          if (matches.length !== 1) return null;
          const match = matches[0]!;
          if (match.status !== input.status || match.text === null) return null;
          match.claimedBy = input.token;
          return match.text;
        },
        {
          method: request.method(),
          url: request.url(),
          bodyKeys,
          status: response.status(),
          token,
          consumedReceipts,
        },
      );
      if (settled) throw Error("Primary response already read");
      if (result !== null) {
        finish();
        return result;
      }
      if (attempt < 14) await sleep(100);
    }
    throw Error("No unique readable response body");
  };
  return Promise.any([primary, fallback()]);
}

export async function inspectPageMutationResponse(
  page: Page,
  response: Response,
) {
  const permit = getPrepareOnlyRequestPermit(response.request());
  return inspectMutationResponse(
    {
      status: () => response.status(),
      headers: () => response.headers(),
      text: () => readPageMutationResponseText(page, response),
      url: () => response.url(),
      request: () => response.request(),
    },
    permit ? { permit } : undefined,
  );
}
