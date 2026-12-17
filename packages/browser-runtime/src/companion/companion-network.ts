import type {
  ApplyClickFacts,
  RawApplyUpload,
  SubmissionActionRequest,
  SubmissionFieldAction,
} from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import { uploadRequestGroup } from "../upload-request-group";
import { mutationResponseSaysError } from "../mutation-response";
import { isSameFormSiteOrigin } from "../page-press-facts";
import type { CompanionCdpEvent } from "./companion-transport";

export function safePage(url: string) {
  const parsed = URL.parse(url);
  return parsed && ["https:", "http:"].includes(parsed.protocol)
    ? { origin: parsed.origin, safePath: parsed.pathname }
    : { origin: null, safePath: null };
}

export function clickFacts(
  before: string,
  after: string,
  requestsAfterClick: SubmissionActionRequest[],
): ApplyClickFacts {
  const pageBefore = safePage(before),
    pageAfter = safePage(after);
  return {
    pageBefore,
    pageAfter,
    requestsAfterClick,
    urlChanged:
      pageBefore.origin !== pageAfter.origin ||
      pageBefore.safePath !== pageAfter.safePath,
  };
}

type Watch = {
  origin?: string;
  send?: boolean;
  current?: () => boolean;
  fieldAction?: (() => SubmissionFieldAction | undefined) | undefined;
};

export interface CompanionSelectedFile {
  name: string;
  size: number;
  mimeType?: string | undefined;
  sequence: number;
}

export interface CompanionUploadEvidence {
  network: NonNullable<RawApplyUpload["network"]>;
  requests: NonNullable<RawApplyUpload["requests"]>;
}

interface UploadCarrierRecord {
  sequence: number;
  completedAt: number | null;
  endpoint: string;
  url: string;
  carriesFile: boolean;
  isMultipart: boolean;
  names: string[];
  size: number | null;
  text: string;
  tokens: string[];
  mimeType: string | undefined;
  httpStatus: number | null;
  blocked: boolean;
  aborted: boolean;
  status: NonNullable<RawApplyUpload["network"]>;
  refusalBody?: unknown;
  pendingInspections: number;
  loadingFinished: boolean;
}

const IDENTITY_TOKEN_WORDS = new Set([
  "id",
  "key",
  "url",
  "uri",
  "path",
  "location",
  "token",
  "handle",
  "uuid",
  "ref",
]);

const PENDING_UPLOAD_STATE_RE =
  /^(?:pending|queued|allocated|initiated|reserved|processing|in[-_\s]?progress|uploading|waiting|started|scheduled)$/iu;

function namesIdentityField(field: string): boolean {
  const leaf =
    field
      .split(/[_\-\s]+|(?<=[a-z\d])(?=[A-Z])/u)
      .at(-1)
      ?.toLowerCase() ?? "";
  return IDENTITY_TOKEN_WORDS.has(leaf);
}

function looksLikeUploadToken(text: string, field: string | null): boolean {
  if (text.length < 6 || text.length > 2_000 || /\s/u.test(text)) return false;
  if (/^\d{4}-\d{2}-\d{2}/u.test(text)) return false;
  if (
    /^(?:application|text|image|audio|video|font|model|multipart)\/[a-z0-9.+-]+$/iu.test(
      text,
    )
  )
    return false;
  return /\d/u.test(text) || (field !== null && namesIdentityField(field));
}

function extractResponseTokens(
  value: unknown,
  into: string[] = [],
  depth = 0,
  field: string | null = null,
): string[] {
  if (depth > 8) return into;
  if (typeof value === "string") {
    const text = value.trim();
    if (looksLikeUploadToken(text, field)) {
      into.push(text.toLowerCase());
      const parsed = URL.parse(text);
      if (parsed && parsed.pathname.length >= 6) {
        into.push(parsed.pathname.toLowerCase());
      }
    }
  } else if (Array.isArray(value)) {
    for (const entry of value) extractResponseTokens(entry, into, depth + 1, field);
  } else if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      extractResponseTokens(entry, into, depth + 1, key);
    }
  }
  return into;
}

function responseBodySaysPending(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((entry) => responseBodySaysPending(entry, depth + 1));
  }
  return Object.entries(value as Record<string, unknown>).some(
    ([name, item]) => {
      const key = name.replace(/[-_\s]/gu, "").toLowerCase();
      if (
        ["status", "state", "uploadstatus", "uploadstate", "phase"].includes(
          key,
        ) &&
        typeof item === "string" &&
        PENDING_UPLOAD_STATE_RE.test(item.trim())
      ) {
        return true;
      }
      if (
        (key === "complete" || key === "completed" || key === "done") &&
        item === false
      ) {
        return true;
      }
      return responseBodySaysPending(item, depth + 1);
    },
  );
}

function parseOptionalJson(text: string): { ok: true; value: unknown } | { ok: false } {
  const stripped = text
    .trimStart()
    .replace(
      /^(?:\)\]\}'\r?\n|while\s*\(\s*1\s*\)\s*;\s*|for\s*\(\s*;\s*;\s*\)\s*;\s*)/u,
      "",
    )
    .trimStart();
  if (!stripped) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(stripped) };
  } catch {
    return { ok: false };
  }
}

function isTextOrFormContentType(contentType: string): boolean {
  return (
    contentType.includes("json") ||
    contentType.includes("x-www-form-urlencoded") ||
    contentType.startsWith("text/")
  );
}

function inspectPostDataEntries(
  entries: unknown,
): {
  hasAny: boolean;
  hasNonInlineEntry: boolean;
  inlineByteLength: number;
  inlineText: string;
} {
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      hasAny: false,
      hasNonInlineEntry: false,
      inlineByteLength: 0,
      inlineText: "",
    };
  }
  let hasNonInlineEntry = false;
  let inlineByteLength = 0;
  const chunks: string[] = [];
  for (const rawEntry of entries) {
    const entry = rawEntry as { bytes?: unknown } | null | undefined;
    if (typeof entry?.bytes !== "string") {
      hasNonInlineEntry = true;
      continue;
    }
    const buf = Buffer.from(entry.bytes, "base64");
    inlineByteLength += buf.byteLength;
    chunks.push(buf.toString("utf8"));
  }
  return {
    hasAny: true,
    hasNonInlineEntry,
    inlineByteLength,
    inlineText: chunks.join(""),
  };
}

function headerValue(
  headers: Record<string, unknown> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && typeof value === "string") return value;
  }
  return undefined;
}

function decodeFilename(raw: string, extended: boolean): string {
  const cleaned = raw.trim().replace(/^"|"$/gu, "");
  if (!extended) return cleaned;
  const parts = cleaned.split("''");
  const encoded = parts.length > 1 ? parts.slice(1).join("''") : cleaned;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function extractMultipartFilenames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(
    /filename(\*)?=("[^"\r\n]*"|[^;\r\n]+)/giu,
  )) {
    const decoded = decodeFilename(match[2] ?? "", match[1] === "*");
    if (decoded) names.add(decoded.toLowerCase());
  }
  return [...names];
}

function safeEndpoint(url: URL): string {
  const clean = String(traceSafe(url.origin + url.pathname));
  return `${url.host}${clean.slice(url.origin.length) || "/"}`;
}

/** CDP request ids are scoped to a target and reused across redirects. */
export class CompanionNetwork {
  mutations = 0;
  mainDocumentStatus: number | null = null;
  inspectRequestPostData?: (
    requestId: string,
    sessionId?: string,
  ) => Promise<string | null>;
  inspectResponseBody?: (
    requestId: string,
    sessionId?: string,
  ) => Promise<string | null>;
  private readonly listeners = new Set<(event: CompanionCdpEvent) => void>();
  private sending = 0;
  private uploadSequence = 0;
  private uploadCompleted = 0;
  private readonly selections: CompanionSelectedFile[] = [];
  private readonly activeUploads = new Map<string, UploadCarrierRecord>();
  private readonly uploadHistory: UploadCarrierRecord[] = [];
  private readonly uploadWaiters = new Set<() => void>();
  private readonly finishedRequests = new Set<string>();
  private readonly finishWaiters = new Map<string, Set<() => void>>();

  rememberSelection(
    name: string,
    size: number,
    mimeType?: string,
  ): CompanionSelectedFile {
    const entry: CompanionSelectedFile = {
      name,
      size,
      ...(mimeType ? { mimeType } : {}),
      sequence: ++this.uploadSequence,
    };
    this.selections.push(entry);
    return entry;
  }

  forgetSelection(file: CompanionSelectedFile): void {
    const index = this.selections.indexOf(file);
    if (index !== -1) this.selections.splice(index, 1);
  }

  private notifyUploadWaiters(): void {
    for (const wake of [...this.uploadWaiters]) wake();
  }

  private notifyRequestFinished(key: string): void {
    this.finishedRequests.add(key);
    const waiters = this.finishWaiters.get(key);
    if (!waiters?.size) return;
    this.finishWaiters.delete(key);
    for (const wake of [...waiters]) wake();
  }

  private waitForRequestFinish(key: string, timeoutMs: number): Promise<void> {
    if (this.finishedRequests.has(key) || timeoutMs <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let waiters = this.finishWaiters.get(key);
      if (!waiters) {
        waiters = new Set();
        this.finishWaiters.set(key, waiters);
      }
      const done = () => {
        clearTimeout(timer);
        waiters?.delete(done);
        if (waiters && waiters.size === 0) this.finishWaiters.delete(key);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      waiters.add(done);
    });
  }

  private async readBodyForInspection(
    key: string,
    requestId: string,
    sessionId: string | undefined,
  ): Promise<string | null> {
    if (!this.inspectResponseBody) return null;
    if (this.finishedRequests.has(key)) {
      return this.inspectResponseBody(requestId, sessionId).catch(() => null);
    }
    const immediate = await this.inspectResponseBody(requestId, sessionId).catch(
      () => null,
    );
    if (immediate !== null) return immediate;
    // Wait for Network.loadingFinished (or a bounded fallback if the transport
    // does not forward loadingFinished) before giving up on a streaming body.
    await this.waitForRequestFinish(key, 200);
    return this.inspectResponseBody(requestId, sessionId).catch(() => null);
  }

  private directCarrierMatchesFile(
    record: UploadCarrierRecord,
    file: CompanionSelectedFile,
  ): boolean {
    if (!record.carriesFile || record.sequence <= file.sequence) return false;
    const lower = file.name.toLowerCase();
    if (record.names.length > 0) return record.names.includes(lower);
    if (record.isMultipart) return false;
    if (record.size === null || file.size <= 0 || record.size !== file.size) {
      return false;
    }
    const fileMime = file.mimeType?.toLowerCase();
    return (
      !record.mimeType ||
      !fileMime ||
      record.mimeType === fileMime ||
      record.mimeType === "application/octet-stream"
    );
  }

  private correlateRecords(file: CompanionSelectedFile): {
    carriers: UploadCarrierRecord[];
    mentions: UploadCarrierRecord[];
    group: UploadCarrierRecord[];
  } {
    const records = this.uploadHistory.filter(
      (record) => record.sequence > file.sequence,
    );
    const lower = file.name.toLowerCase();
    return uploadRequestGroup(
      records,
      lower,
      (record) => this.directCarrierMatchesFile(record, file),
      (record) => record.names.length === 0 || record.names.includes(lower),
    );
  }

  uploadEvidence(
    file: CompanionSelectedFile,
  ): CompanionUploadEvidence | undefined {
    const { carriers, group } = this.correlateRecords(file);
    if (!group.length) return undefined;
    const requests = group.map((record) => ({
      endpoint: record.endpoint,
      status: record.httpStatus,
      blocked: record.blocked,
    }));
    if (
      group.some(
        (record) =>
          record.status === "pending" || record.pendingInspections > 0,
      )
    ) {
      return { network: "pending", requests };
    }
    const order = (record: UploadCarrierRecord) => record.completedAt ?? 0;
    const lastCarrier = [...carriers]
      .sort((a, b) => order(a) - order(b))
      .at(-1);
    if (lastCarrier?.status === "rejected") {
      return { network: "rejected", requests };
    }
    const after = lastCarrier ? order(lastCarrier) : 0;
    if (
      group.some(
        (record) =>
          record.status === "rejected" &&
          order(record) > after &&
          (record.carriesFile || !record.aborted),
      )
    ) {
      return { network: "rejected", requests };
    }
    if (lastCarrier?.status === "unconfirmed") {
      return { network: "unconfirmed", requests };
    }
    return lastCarrier ? { network: "accepted", requests } : undefined;
  }

  async waitForUploadSettle(
    file: CompanionSelectedFile,
    options: {
      startWaitMs: number;
      maxWaitMs: number;
      signal?: AbortSignal | undefined;
    },
  ): Promise<boolean> {
    const { startWaitMs, maxWaitMs, signal } = options;
    const waitStep = (ms: number) =>
      new Promise<void>((resolve) => {
        if (signal?.aborted || ms <= 0) {
          resolve();
          return;
        }
        const done = () => {
          clearTimeout(timer);
          this.uploadWaiters.delete(done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        this.uploadWaiters.add(done);
        signal?.addEventListener("abort", done, { once: true });
      });

    const hasRelevant = () => {
      const { group } = this.correlateRecords(file);
      if (group.length > 0) return true;
      return this.uploadHistory.some(
        (record) =>
          record.sequence > file.sequence && record.pendingInspections > 0,
      );
    };
    const hasPending = () => {
      const { group } = this.correlateRecords(file);
      if (
        group.some(
          (record) =>
            record.status === "pending" || record.pendingInspections > 0,
        )
      ) {
        return true;
      }
      return this.uploadHistory.some(
        (record) =>
          record.sequence > file.sequence && record.pendingInspections > 0,
      );
    };

    const startDeadline = Date.now() + startWaitMs;
    while (!signal?.aborted && !hasRelevant()) {
      const remaining = startDeadline - Date.now();
      if (remaining <= 0) break;
      await waitStep(Math.min(remaining, 80));
    }
    if (signal?.aborted || !hasRelevant()) return false;

    const settleDeadline = Date.now() + maxWaitMs;
    let handoffDeadline: number | null = null;
    while (!signal?.aborted) {
      const remaining = settleDeadline - Date.now();
      if (remaining <= 0) break;
      if (hasPending()) {
        handoffDeadline = null;
        await waitStep(Math.min(remaining, 120));
        continue;
      }
      // Allow a brief presign -> storage PUT handoff gap when a mention has
      // resolved and handed out a URL/token before the carrier starts.
      const { carriers, mentions } = this.correlateRecords(file);
      if (
        carriers.length === 0 &&
        mentions.some((record) => record.status === "accepted")
      ) {
        handoffDeadline ??= Math.min(settleDeadline, Date.now() + 300);
        const handoffRemaining = handoffDeadline - Date.now();
        if (handoffRemaining <= 0) break;
        await waitStep(Math.min(handoffRemaining, 80));
        continue;
      }
      break;
    }
    if (!signal?.aborted && !hasPending() && this.uploadEvidence(file)) {
      // Allow React/ATS dropzone state to commit the completed chip/status text.
      await waitStep(25);
      return true;
    }
    return false;
  }

  private trackUploadEvent(event: CompanionCdpEvent): void {
    const { method, params, sessionId } = event;
    const requestId =
      typeof params.requestId === "string" ? params.requestId : "";
    if (!requestId) return;
    const key = `${sessionId ?? ""}:${requestId}`;

    if (method === "Network.requestWillBeSent") {
      if (this.sending > 0 || this.selections.length === 0) return;
      const type = typeof params.type === "string" ? params.type : "Other";
      if (!["XHR", "Fetch", "Other"].includes(type)) return;
      const request = params.request as
        | {
            url?: string;
            method?: string;
            headers?: Record<string, unknown>;
            postData?: string;
            postDataEntries?: unknown;
            hasPostData?: boolean;
          }
        | undefined;
      if (!request?.url || !request.method) return;
      if (!["POST", "PUT", "PATCH"].includes(request.method.toUpperCase()))
        return;
      const url = URL.parse(request.url);
      if (!url?.host || !["https:", "http:"].includes(url.protocol)) return;
      if (params.redirectResponse && this.activeUploads.has(key)) {
        // Redirect continues the same tracked upload request.
        const existing = this.activeUploads.get(key)!;
        existing.endpoint = safeEndpoint(url);
        existing.url = url.href.toLowerCase();
        return;
      }
      this.finishedRequests.delete(key);
      const contentType = (
        headerValue(request.headers, "content-type") ?? ""
      ).toLowerCase();
      const isMultipart = contentType.includes("multipart/form-data");
      const rawLength = headerValue(request.headers, "content-length");
      const parsedLength =
        rawLength !== undefined && /^\d+$/u.test(rawLength.trim())
          ? Number(rawLength.trim())
          : null;
      const entriesInfo = inspectPostDataEntries(request.postDataEntries);
      const inlineText =
        typeof request.postData === "string" && request.postData.length > 0
          ? request.postData
          : entriesInfo.inlineText;
      const hasAnyBody = Boolean(
        request.hasPostData ||
          inlineText.length > 0 ||
          entriesInfo.hasAny ||
          (parsedLength !== null && parsedLength > 0),
      );
      const isTextOrForm = !isMultipart && isTextOrFormContentType(contentType);
      const inlineNames = isMultipart
        ? extractMultipartFilenames(
            [
              typeof request.postData === "string" ? request.postData : "",
              entriesInfo.inlineText,
            ].join("\n"),
          )
        : [];
      const hasCompleteInlineMultipart =
        isMultipart &&
        !entriesInfo.hasNonInlineEntry &&
        (entriesInfo.hasAny ||
          (typeof request.postData === "string" && request.postData.length > 0));
      const needsPostDataInspection =
        isMultipart &&
        inlineNames.length === 0 &&
        Boolean(request.hasPostData) &&
        !hasCompleteInlineMultipart &&
        Boolean(this.inspectRequestPostData);

      const inlineBinarySize =
        !isMultipart && !isTextOrForm
          ? parsedLength !== null
            ? parsedLength
            : entriesInfo.hasAny && !entriesInfo.hasNonInlineEntry
              ? entriesInfo.inlineByteLength
              : typeof request.postData === "string"
                ? Buffer.byteLength(request.postData, "utf8")
                : null
          : null;

      const carriesFile = isMultipart
        ? inlineNames.length > 0 || needsPostDataInspection
        : !isTextOrForm && hasAnyBody;

      const record: UploadCarrierRecord = {
        sequence: ++this.uploadSequence,
        completedAt: null,
        endpoint: safeEndpoint(url),
        url: url.href.toLowerCase(),
        carriesFile,
        isMultipart,
        names: inlineNames,
        size: inlineBinarySize,
        text: isMultipart
          ? ""
          : inlineText.length <= 64_000
            ? inlineText.toLowerCase()
            : "",
        tokens: [],
        mimeType: isMultipart
          ? undefined
          : contentType.split(";")[0]?.trim() || undefined,
        httpStatus: null,
        blocked: false,
        aborted: false,
        status: "pending",
        pendingInspections: needsPostDataInspection ? 1 : 0,
        loadingFinished: false,
      };
      this.activeUploads.set(key, record);
      this.uploadHistory.push(record);
      this.notifyUploadWaiters();
      if (needsPostDataInspection && this.inspectRequestPostData) {
        void this.inspectRequestPostData(requestId, sessionId)
          .then((postData) => {
            if (typeof postData === "string" && postData.length > 0) {
              const found = extractMultipartFilenames(postData);
              record.names = found;
              record.carriesFile = found.length > 0;
            } else {
              record.carriesFile = false;
            }
          })
          .catch(() => {
            record.carriesFile = false;
          })
          .finally(() => {
            record.pendingInspections = Math.max(
              0,
              record.pendingInspections - 1,
            );
            this.notifyUploadWaiters();
          });
      }
      return;
    }

    if (method === "Network.requestWillBeSentExtraInfo") {
      const record = this.activeUploads.get(key);
      if (!record) return;
      const headers = params.headers as Record<string, unknown> | undefined;
      const contentType = (
        headerValue(headers, "content-type") ?? ""
      ).toLowerCase();
      if (contentType && !record.isMultipart) {
        if (contentType.includes("multipart/form-data")) {
          record.isMultipart = true;
          record.size = null;
          record.mimeType = undefined;
          const found = record.text ? extractMultipartFilenames(record.text) : [];
          record.text = "";
          if (found.length > 0) {
            record.names = found;
            record.carriesFile = true;
          } else if (this.inspectRequestPostData) {
            record.carriesFile = true;
            record.pendingInspections += 1;
            void this.inspectRequestPostData(requestId, sessionId)
              .then((postData) => {
                if (typeof postData === "string" && postData.length > 0) {
                  const names = extractMultipartFilenames(postData);
                  record.names = names;
                  record.carriesFile = names.length > 0;
                } else {
                  record.carriesFile = false;
                }
              })
              .catch(() => {
                record.carriesFile = false;
              })
              .finally(() => {
                record.pendingInspections = Math.max(
                  0,
                  record.pendingInspections - 1,
                );
                this.notifyUploadWaiters();
              });
          } else {
            record.carriesFile = false;
          }
        } else if (isTextOrFormContentType(contentType)) {
          record.carriesFile = false;
          record.size = null;
          record.mimeType = contentType.split(";")[0]?.trim() || undefined;
        } else if (!record.mimeType) {
          record.mimeType = contentType.split(";")[0]?.trim() || undefined;
        }
      }
      if (!record.isMultipart && record.carriesFile && record.size === null) {
        const rawLength = headerValue(headers, "content-length");
        if (rawLength !== undefined && /^\d+$/u.test(rawLength.trim())) {
          record.size = Number(rawLength.trim());
        }
      }
      this.notifyUploadWaiters();
      return;
    }

    if (method === "Network.loadingFinished") {
      const record = this.activeUploads.get(key);
      if (record) record.loadingFinished = true;
      this.notifyRequestFinished(key);
      return;
    }

    if (method === "Network.responseReceived") {
      const record = this.activeUploads.get(key);
      if (!record || record.completedAt !== null) return;
      const response = params.response as
        | { status?: number; mimeType?: string; headers?: Record<string, unknown> }
        | undefined;
      const status = typeof response?.status === "number" ? response.status : null;
      if (status === null || (status >= 300 && status < 400)) return;
      record.httpStatus = status;
      if (status >= 400) {
        record.status = "rejected";
        record.completedAt = ++this.uploadCompleted;
        this.activeUploads.delete(key);
        this.notifyUploadWaiters();
        return;
      }
      if (status >= 200 && status < 300) {
        if (status === 204) {
          record.status = "accepted";
          record.completedAt = ++this.uploadCompleted;
          this.activeUploads.delete(key);
          this.notifyUploadWaiters();
          return;
        }
        if (status !== 200 && status !== 201) {
          record.status = record.carriesFile ? "unconfirmed" : "accepted";
          record.completedAt = ++this.uploadCompleted;
          this.activeUploads.delete(key);
          this.notifyUploadWaiters();
          return;
        }
        const mime = (
          response?.mimeType ??
          headerValue(response?.headers, "content-type") ??
          ""
        ).toLowerCase();
        const rawLength = headerValue(response?.headers, "content-length")?.trim();
        const emptyBody = rawLength === "0";
        const shouldInspect =
          !emptyBody &&
          Boolean(this.inspectResponseBody) &&
          (mime.includes("json") ||
            mime.includes("xml") ||
            mime.startsWith("text/") ||
            mime === "");
        if (shouldInspect) {
          record.pendingInspections += 1;
          void this.readBodyForInspection(key, requestId, sessionId)
            .then((body) => {
              if (record.completedAt !== null) return;
              if (body !== null && body.trim().length > 0) {
                const parsed = parseOptionalJson(body);
                if (parsed.ok) {
                  if (mutationResponseSaysError(parsed.value)) {
                    record.status = "rejected";
                    record.refusalBody = parsed.value;
                  } else if (
                    record.carriesFile &&
                    responseBodySaysPending(parsed.value)
                  ) {
                    record.status = "unconfirmed";
                  } else {
                    record.status = "accepted";
                    record.tokens = extractResponseTokens(parsed.value);
                  }
                } else if (
                  /<(?:[\w.-]+:)?Error(?:\s|>|\/)/iu.test(body) ||
                  mutationResponseSaysError(body)
                ) {
                  record.status = "rejected";
                  record.refusalBody = body;
                } else {
                  record.status = "accepted";
                }
              } else if (mime.includes("json") && record.carriesFile) {
                record.status = "unconfirmed";
              } else {
                record.status = "accepted";
              }
            })
            .catch(() => {
              if (record.completedAt !== null) return;
              record.status =
                mime.includes("json") && record.carriesFile
                  ? "unconfirmed"
                  : "accepted";
            })
            .finally(() => {
              if (record.completedAt === null) {
                record.completedAt = ++this.uploadCompleted;
              }
              this.activeUploads.delete(key);
              record.pendingInspections = Math.max(
                0,
                record.pendingInspections - 1,
              );
              this.notifyUploadWaiters();
            });
        } else {
          record.status = "accepted";
          record.completedAt = ++this.uploadCompleted;
          this.activeUploads.delete(key);
          this.notifyUploadWaiters();
        }
      }
      return;
    }

    if (method === "Network.loadingFailed") {
      this.notifyRequestFinished(key);
      const record = this.activeUploads.get(key);
      if (!record || record.completedAt !== null) return;
      const errorText =
        typeof params.errorText === "string" ? params.errorText : "";
      record.blocked = /BLOCKED_BY_CLIENT/iu.test(errorText);
      record.aborted = /ERR_ABORTED/iu.test(errorText);
      record.status = "rejected";
      record.completedAt = ++this.uploadCompleted;
      this.activeUploads.delete(key);
      this.notifyUploadWaiters();
    }
  }

  event(event: CompanionCdpEvent, isMainFrame = true) {
    if (event.method === "Network.requestWillBeSent") {
      const request = event.params.request as { method: string };
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method))
        this.mutations++;
    } else if (
      event.method === "Network.responseReceived" &&
      !event.sessionId &&
      isMainFrame &&
      event.params.type === "Document"
    ) {
      const status = (
        event.params.response as { status?: unknown } | undefined
      )?.status;
      if (typeof status === "number" && Number.isFinite(status))
        this.mainDocumentStatus = status;
    }
    this.trackUploadEvent(event);
    for (const listener of this.listeners) listener(event);
  }

  watch(options: Watch) {
    const active = new Map<string, SubmissionActionRequest>();
    const observed: SubmissionActionRequest[] = [];
    if (options.send) this.sending++;
    const receive = ({ method, params, sessionId }: CompanionCdpEvent) => {
      const key = `${sessionId ?? ""}:${String(params.requestId)}`;
      const previous = active.get(key);
      const finish = (status: number | null, failure: string | null = null) => {
        if (!previous) return;
        previous.status = status;
        previous.failure = failure;
        active.delete(key);
        if (options.current) observed.push(previous);
      };
      if (method === "Network.responseReceived") {
        finish((params.response as { status: number }).status);
      } else if (method === "Network.loadingFailed") {
        finish(
          null,
          (typeof params.errorText === "string"
            ? params.errorText
            : "Network error"
          ).slice(0, 120),
        );
      } else if (method === "Network.requestWillBeSent") {
        if (params.redirectResponse)
          finish((params.redirectResponse as { status: number }).status);
        if (
          !["XHR", "Fetch", "Document", "Other"].includes(String(params.type))
        )
          return;
        const request = params.request as { url: string; method: string };
        const url = URL.parse(request.url);
        if (!url?.host || !["https:", "http:"].includes(url.protocol)) return;
        const mutation = !["GET", "HEAD", "OPTIONS"].includes(request.method);
        const related = isSameFormSiteOrigin(url, options.origin);
        if (
          options.current &&
          (this.sending || !mutation || !related || !options.current())
        )
          return;
        const sourceAction = options.fieldAction?.();
        const entry: SubmissionActionRequest = {
          method: request.method,
          host: url.host,
          path:
            String(traceSafe(url.origin + url.pathname)).slice(
              url.origin.length,
            ) || "/",
          status: null,
          failure: null,
          finalSubmit:
            !!(options.send || options.current) &&
            related &&
            mutation &&
            !sourceAction,
          ...(sourceAction ? { sourceAction } : {}),
        };
        active.set(key, entry);
        if (!options.current) observed.push(entry);
      }
    };
    this.listeners.add(receive);
    return {
      stop: () => {
        if (this.listeners.delete(receive) && options.send) this.sending--;
      },
      flush: () =>
        Promise.resolve(observed.splice(0).map((entry) => ({ ...entry }))),
    };
  }
}
