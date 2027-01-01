export interface ObservedMutationResponse {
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
          const reqType = (
            reqCopy.headers.get("content-type") ?? ""
          ).toLowerCase();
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
