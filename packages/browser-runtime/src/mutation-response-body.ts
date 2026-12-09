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
  const start = (method: string, url: string, body: unknown) => {
    if (!/^(?:POST|PUT|PATCH)$/u.test(method)) return null;
    const text =
      typeof body === "string"
        ? body
        : body instanceof URLSearchParams
          ? body.toString()
          : null;
    let bodyKey: string;
    if (text !== null) bodyKey = `text:${text}`;
    else if (body instanceof FormData) {
      const files = [...body]
        .filter(
          (entry): entry is [string, File] => typeof entry[1] !== "string",
        )
        .map(([field, file]) => [field, file.name, file.size]);
      bodyKey = JSON.stringify(
        files.length ? ["files", files] : ["fields", [...body]],
      );
    } else if (body instanceof File)
      bodyKey = JSON.stringify(["files", [["", body.name, body.size]]]);
    else if (body instanceof Blob) bodyKey = `bytes:${body.size}`;
    else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body))
      bodyKey = `bytes:${body.byteLength}`;
    else return null;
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
  const fetch = window.fetch.bind(window);
  window.fetch = async (resource, init) => {
    const request = resource instanceof Request ? resource : null;
    const entry = start(
      (init?.method ?? request?.method ?? "GET").toUpperCase(),
      resource instanceof Request
        ? resource.url
        : typeof resource === "string"
          ? resource
          : resource.href,
      init?.body,
    );
    const response = await fetch(resource, init);
    if (entry) {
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
  const fallback = async (): Promise<string> => {
    const bodyKeys = await requestBodyKeys(request);
    const headers = request.headers();
    const contentType = (headers["content-type"] ?? "").toLowerCase();
    const contentLength = Number(headers["content-length"] ?? "0");
    const hasUploadBodyHeader =
      contentType.includes("multipart/form-data") ||
      (contentType.length > 0 &&
        !contentType.includes("json") &&
        !contentType.includes("x-www-form-urlencoded") &&
        !contentType.startsWith("text/")) ||
      (Number.isFinite(contentLength) && contentLength > 0);
    const opaqueUpload =
      !bodyKeys.length &&
      /^(?:POST|PUT|PATCH)$/u.test(request.method()) &&
      request.postDataBuffer() === null &&
      hasUploadBodyHeader;
    if (!bodyKeys.length && !opaqueUpload) throw Error("Opaque request body");
    const frame = request.frame();
    if (frame.page() !== page) throw Error("Wrong page");
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const result = await frame.evaluate(
        (input) => {
          const entries = (window as unknown as Record<string, unknown>)
            .__nestorMutationResponses as
            | ObservedMutationResponse[]
            | undefined;
          const matches =
            entries?.filter(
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
            ) ?? [];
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
        },
      );
      if (result !== null) return result;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error("No unique readable response body");
  };
  return Promise.any([response.text(), fallback()]);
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
