import { mutationResponseSaysError } from "../../requests/mutation-response";
import type { CompanionCdpEvent } from "../companion-transport";
import type { NetworkState } from "./network-state";
import { type UploadCarrierRecord } from "./network-state";
import {
  extractResponseTokens,
  responseBodySaysPending,
  parseOptionalJson,
} from "./response-bodies";
import {
  isTextOrFormContentType,
  inspectPostDataEntries,
  headerValue,
  extractMultipartFilenames,
  safeEndpoint,
} from "./request-bodies";
import {
  notifyUploadWaiters,
  notifyRequestFinished,
  readBodyForInspection,
} from "./upload-waits";

/** Reads which files a form upload names. A body that cannot be read carries no known file. */
function readUploadNames(
  net: NetworkState,
  record: UploadCarrierRecord,
  requestId: string,
  sessionId: string | undefined,
): void {
  if (!net.inspectRequestPostData) return;
  void net
    .inspectRequestPostData(requestId, sessionId)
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
      record.pendingInspections = Math.max(0, record.pendingInspections - 1);
      notifyUploadWaiters(net);
    });
}

function finishUpload(
  net: NetworkState,
  key: string,
  record: UploadCarrierRecord,
  status: UploadCarrierRecord["status"],
): void {
  record.status = status;
  record.completedAt = ++net.uploadCompleted;
  net.activeUploads.delete(key);
  notifyUploadWaiters(net);
}

type SentRequest = {
  url: string;
  method: string;
  headers?: Record<string, unknown>;
  postData?: string;
  postDataEntries?: unknown;
  hasPostData?: boolean;
};

/** What a request says it carries, as far as its own headers and body tell. */
function describeUpload(
  net: NetworkState,
  request: SentRequest,
  url: URL,
): { record: UploadCarrierRecord; needsPostDataInspection: boolean } {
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
    Boolean(net.inspectRequestPostData);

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
    sequence: ++net.uploadSequence,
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

  return { record, needsPostDataInspection };
}

function uploadRequested(net: NetworkState, event: UploadEvent): void {
  const { key, requestId, params, sessionId } = event;
  if (net.sending > 0 || net.selections.length === 0) return;
  const type = typeof params.type === "string" ? params.type : "Other";
  if (!["XHR", "Fetch", "Other"].includes(type)) return;
  const request = params.request as Partial<SentRequest> | undefined;
  if (!request?.url || !request.method) return;
  if (!["POST", "PUT", "PATCH"].includes(request.method.toUpperCase())) return;
  const url = URL.parse(request.url);
  if (!url?.host || !["https:", "http:"].includes(url.protocol)) return;
  const existing = net.activeUploads.get(key);
  if (params.redirectResponse && existing) {
    // Redirect continues the same tracked upload request.
    existing.endpoint = safeEndpoint(url);
    existing.url = url.href.toLowerCase();
    return;
  }
  net.finishedRequests.delete(key);
  const { record, needsPostDataInspection } = describeUpload(
    net,
    request as SentRequest,
    url,
  );
  net.activeUploads.set(key, record);
  net.uploadHistory.push(record);
  notifyUploadWaiters(net);
  if (needsPostDataInspection)
    readUploadNames(net, record, requestId, sessionId);
}

/** The headers really sent can arrive after the request itself and correct what it seemed to be. */
function applySentContentType(
  net: NetworkState,
  record: UploadCarrierRecord,
  contentType: string,
  event: UploadEvent,
): void {
  if (contentType.includes("multipart/form-data")) {
    record.isMultipart = true;
    record.size = null;
    record.mimeType = undefined;
    const found = record.text ? extractMultipartFilenames(record.text) : [];
    record.text = "";
    if (found.length > 0) {
      record.names = found;
      record.carriesFile = true;
    } else if (net.inspectRequestPostData) {
      record.carriesFile = true;
      record.pendingInspections += 1;
      readUploadNames(net, record, event.requestId, event.sessionId);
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

function uploadHeadersSent(net: NetworkState, event: UploadEvent): void {
  const record = net.activeUploads.get(event.key);
  if (!record) return;
  const headers = event.params.headers as Record<string, unknown> | undefined;
  const contentType = (
    headerValue(headers, "content-type") ?? ""
  ).toLowerCase();
  if (contentType && !record.isMultipart)
    applySentContentType(net, record, contentType, event);
  if (!record.isMultipart && record.carriesFile && record.size === null) {
    const rawLength = headerValue(headers, "content-length");
    if (rawLength !== undefined && /^\d+$/u.test(rawLength.trim())) {
      record.size = Number(rawLength.trim());
    }
  }
  notifyUploadWaiters(net);
}

/** What the site's own answer to an upload says about it. */
function applyResponseBody(
  record: UploadCarrierRecord,
  body: string | null,
  mime: string,
): void {
  if (body !== null && body.trim().length > 0) {
    const parsed = parseOptionalJson(body);
    if (parsed.ok) {
      if (mutationResponseSaysError(parsed.value)) {
        record.status = "rejected";
        record.refusalBody = parsed.value;
      } else if (record.carriesFile && responseBodySaysPending(parsed.value)) {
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
}

function readUploadAnswer(
  net: NetworkState,
  record: UploadCarrierRecord,
  mime: string,
  { key, requestId, sessionId }: UploadEvent,
): void {
  record.pendingInspections += 1;
  void readBodyForInspection(net, key, requestId, sessionId)
    .then((body) => {
      if (record.completedAt === null) applyResponseBody(record, body, mime);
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
        record.completedAt = ++net.uploadCompleted;
      }
      net.activeUploads.delete(key);
      record.pendingInspections = Math.max(0, record.pendingInspections - 1);
      notifyUploadWaiters(net);
    });
}

function uploadAnswered(net: NetworkState, event: UploadEvent): void {
  const { key, params } = event;
  const record = net.activeUploads.get(key);
  if (!record || record.completedAt !== null) return;
  const response = params.response as
    | { status?: number; mimeType?: string; headers?: Record<string, unknown> }
    | undefined;
  const status = typeof response?.status === "number" ? response.status : null;
  if (status === null || (status >= 300 && status < 400)) return;
  record.httpStatus = status;
  if (status >= 400) return finishUpload(net, key, record, "rejected");
  if (status < 200) return;
  if (status === 204) return finishUpload(net, key, record, "accepted");
  if (status !== 200 && status !== 201)
    return finishUpload(
      net,
      key,
      record,
      record.carriesFile ? "unconfirmed" : "accepted",
    );
  const mime = (
    response?.mimeType ??
    headerValue(response?.headers, "content-type") ??
    ""
  ).toLowerCase();
  const rawLength = headerValue(response?.headers, "content-length")?.trim();
  const readable =
    rawLength !== "0" &&
    Boolean(net.inspectResponseBody) &&
    (mime.includes("json") ||
      mime.includes("xml") ||
      mime.startsWith("text/") ||
      mime === "");
  if (readable) readUploadAnswer(net, record, mime, event);
  else finishUpload(net, key, record, "accepted");
}

function uploadFailed(net: NetworkState, { key, params }: UploadEvent): void {
  notifyRequestFinished(net, key);
  const record = net.activeUploads.get(key);
  if (!record || record.completedAt !== null) return;
  const errorText =
    typeof params.errorText === "string" ? params.errorText : "";
  record.blocked = /BLOCKED_BY_CLIENT/iu.test(errorText);
  record.aborted = /ERR_ABORTED/iu.test(errorText);
  finishUpload(net, key, record, "rejected");
}

type UploadEvent = CompanionCdpEvent & { requestId: string; key: string };

/** Follows every upload from its request to the site's answer. */
export function trackUploadEvent(
  net: NetworkState,
  event: CompanionCdpEvent,
): void {
  const { method, params, sessionId } = event;
  const requestId =
    typeof params.requestId === "string" ? params.requestId : "";
  if (!requestId) return;
  const upload = {
    ...event,
    requestId,
    key: `${sessionId ?? ""}:${requestId}`,
  };
  if (method === "Network.requestWillBeSent") uploadRequested(net, upload);
  else if (method === "Network.requestWillBeSentExtraInfo")
    uploadHeadersSent(net, upload);
  else if (method === "Network.responseReceived") uploadAnswered(net, upload);
  else if (method === "Network.loadingFailed") uploadFailed(net, upload);
  else if (method === "Network.loadingFinished") {
    const record = net.activeUploads.get(upload.key);
    if (record) record.loadingFinished = true;
    notifyRequestFinished(net, upload.key);
  }
}
