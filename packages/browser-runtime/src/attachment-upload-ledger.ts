import { createHash } from "node:crypto";
import type { Page, Request, Response } from "playwright";
import type { RawApplyPage, RawApplyUpload } from "@nestor/contracts";

import {
  installMutationResponseBodyObserver,
  inspectPageMutationResponse,
  readPageMutationResponseText,
} from "./mutation-response-body";
import { mutationResponseSaysError } from "./mutation-response";

/**
 * What the site's own server said about each file sent from a page.
 *
 * A file input holding a file, or a chip showing its name, says nothing about
 * whether the upload reached the site: async widgets show the name the moment
 * a file is picked. The requests around the file do:
 *
 * - a carrier sends the file itself: a multipart body that names it, or a raw
 *   body of its size (a presigned storage PUT);
 * - a mention is a JSON or form request that names the file (a presign, a
 *   register, an autosave, telemetry);
 * - a linked request carries a key, id or URL that an earlier answer about
 *   the file handed out (the storage PUT to a presigned URL, the confirm that
 *   registers the uploaded key).
 *
 * Outcomes are ordered by when they completed. Only a carrier that got
 * through proves the file arrived, and only while no refusal came after it:
 * a carrier refusal stands until a later carrier succeeds. After storage
 * accepts the file, follow-up requests need their own upload refusal. A
 * mention or linked request that succeeds proves nothing (an autosave naming
 * the file, or a confirm after the storage refused it). A carrier got
 * through only when the shared mutation-response check judged it "accepted":
 * the fence's upload permit for that exact request plus a storage receipt.
 * "Unconfirmed" is not attached. A carrier Nestor's own fence held back
 * (including one whose redirect would have left its endpoint) never counts.
 *
 * Known gaps, on the eval as such: chunked or resumable uploads (tus and
 * similar), uploads that started before the page was watched, and a page
 * that reloaded after the upload.
 */
interface UploadRecord {
  /** The order its answer arrived in; null while it waits. */
  completedAt: number | null;
  sequence?: number;
  request?: Request;
  httpStatus?: number;
  carriesFile: boolean;
  /** Carrier: the file names its multipart body gives. */
  names: readonly string[];
  /** Carrier: the raw body's size. */
  size: number | null;
  /** Mention: the request body, lowercased. */
  text: string;
  url: string;
  endpoint: string;
  /** Keys, ids and URLs a successful answer handed out. */
  tokens: string[];
  status: "pending" | "accepted" | "rejected" | "unconfirmed";
  /** Body of a nominally successful follow-up that reported an error. */
  refusalBody?: unknown;
  /** Held back by Nestor's own fence; the site never saw it. */
  blocked: boolean;
  /** Cancelled by navigation/page unload (`net::ERR_ABORTED`), not refused by the server. */
  aborted?: boolean;
  /**
   * The exact file the fence's upload permit let this request carry. A
   * request with one is a carrier whatever its content type.
   */
  identity: FileIdentity | null;
  guardRefusal?: string;
}

interface FileIdentity {
  field: string | null;
  name: string;
  size: number;
  sha256?: string;
  startedAfter?: number;
  /** Main-frame URL-commit epoch (`framenavigated`, including pushState). */
  navigationEpoch?: number;
}

const ledgers = new WeakMap<Page, UploadRecord[]>();
const settleWaiters = new WeakMap<Page, Set<() => void>>();
const mainFrameNavEpoch = new WeakMap<Page, number>();
const applicationSubmitRequests = new WeakSet<Request>();

function notifyUploadActivity(page: Page): void {
  const waiters = settleWaiters.get(page);
  if (!waiters?.size) return;
  for (const wake of [...waiters]) wake();
}

/** A model-designated Send carries the whole form, not an upload verdict. */
export function rememberApplicationSubmitRequest(request: Request): void {
  applicationSubmitRequests.add(request);
}

export function isApplicationSubmitRequest(request: Request): boolean {
  return applicationSubmitRequests.has(request);
}
/**
 * The file Nestor gave each file control, by the control's handle. Some
 * widgets empty the input the moment they take the file (and send it
 * themselves), so a later read of the input cannot say which file it was.
 */
const given = new WeakMap<Page, Map<string, FileIdentity>>();
const controlHandle = (control: { ref?: string; index: number }) =>
  control.ref ?? `c${control.index}`;

/**
 * Notes the file Nestor put in this control, for when its input empties.
 * A chooser identifies its input only after clicking. Move the same entry
 * there so synchronous change-handler requests keep their original sequence
 * and a single selection never counts twice.
 */
export function rememberAttachedFile(
  page: Page,
  ref: string,
  file: FileIdentity,
): {
  bind: (inputRef: string, field: string | null) => void;
  rollback: () => void;
} {
  let files = given.get(page);
  if (!files) given.set(page, (files = new Map<string, FileIdentity>()));
  const selections = files;
  const previous = selections.get(ref);
  const entry: FileIdentity = {
    ...file,
    startedAfter: sequence,
    navigationEpoch: mainFrameNavEpoch.get(page) ?? 0,
  };
  selections.set(ref, entry);
  let bound = ref;
  let replaced = previous;
  return {
    bind(inputRef, field) {
      if (inputRef === ref || selections.get(ref) !== entry) return;
      selections.delete(ref);
      bound = inputRef;
      replaced = selections.get(bound);
      entry.field = field;
      selections.set(bound, entry);
    },
    rollback() {
      if (selections.get(bound) !== entry) return;
      if (replaced) selections.set(bound, replaced);
      else selections.delete(bound);
      if (bound !== ref && previous && !selections.has(ref))
        selections.set(ref, previous);
    },
  };
}

/**
 * True when a POST/PUT/PATCH request carrying or naming the remembered file
 * for `ref` started after `rememberAttachedFile(page, ref, ...)`, ignoring
 * unrelated autosave or telemetry requests on the same page.
 */
export function hasCorrelatedUploadActivity(page: Page, ref: string): boolean {
  const entry = given.get(page)?.get(ref);
  if (!entry) return false;
  const records = ledgers.get(page);
  if (!records?.length) return false;
  const lowerName = entry.name.toLowerCase();
  const startedAfter = entry.startedAfter ?? 0;
  return records.some((record) => {
    if ((record.sequence ?? 0) <= startedAfter) return false;
    if (record.blocked) return false;
    if (record.identity === entry) return true;
    if (record.names.includes(lowerName)) return true;
    if (entry.size > 0 && record.size === entry.size) return true;
    if (lowerName.length > 0 && record.text.includes(lowerName)) return true;
    return false;
  });
}
/** Answers in the order they arrived; milliseconds tie too often. */
let answered = 0;
let sequence = 0;

function decodeFilename(raw: string, extended: boolean): string {
  const value = raw.trim().replace(/^"|"$/gu, "");
  if (!extended) return value;
  // filename*=UTF-8''%E6%97%A5%E6%9C%AC.pdf
  const encoded = value.replace(/^[\w-]+'[\w-]*'/u, "");
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function fileNamesIn(body: Buffer): string[] {
  const names = new Set<string>();
  // Part headers are UTF-8; the file bytes around them do not matter here.
  const text = body.toString("utf8");
  for (const match of text.matchAll(
    /filename(\*)?=("[^"\r\n]*"|[^;\r\n]+)/giu,
  )) {
    const name = decodeFilename(match[2]!, match[1] === "*");
    if (name) names.add(name.toLowerCase());
  }
  return [...names];
}

function add(records: UploadRecord[], record: UploadRecord): UploadRecord {
  record.sequence = ++sequence;
  records.push(record);
  return record;
}

function track(records: UploadRecord[], request: Request): UploadRecord | null {
  const method = request.method();
  if (method !== "POST" && method !== "PUT" && method !== "PATCH") return null;
  const body = request.postDataBuffer();
  const base = {
    completedAt: null,
    url: request.url().toLowerCase(),
    endpoint: `${new URL(request.url()).host}${new URL(request.url()).pathname}`,
    tokens: [],
    status: "pending" as const,
    blocked: false,
    identity: null,
  };
  const type = (request.headers()["content-type"] ?? "").toLowerCase();
  if (!body || body.length === 0) {
    // A body-less confirm whose URL may carry a handed-out key.
    return add(records, {
      ...base,
      carriesFile: false,
      names: [],
      size: null,
      text: "",
    });
  }
  if (type.includes("multipart/form-data")) {
    const names = fileNamesIn(body);
    if (!names.length) return null;
    return add(records, {
      ...base,
      carriesFile: true,
      names,
      size: null,
      text: "",
    });
  }
  if (
    type.includes("json") ||
    type.includes("x-www-form-urlencoded") ||
    type.startsWith("text/")
  ) {
    return add(records, {
      ...base,
      carriesFile: false,
      names: [],
      size: null,
      text: body.toString("utf8").toLowerCase(),
    });
  }
  return add(records, {
    ...base,
    carriesFile: true,
    names: [],
    size: body.length,
    text: "",
  });
}

// Answer fields that hand out an identity for the file, whatever its shape:
// key, id, fileId, upload_id, url, location, path, token, handle.
const identityWords = new Set([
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
const namesIdentity = (field: string) =>
  identityWords.has(
    field
      .split(/[_\-\s]+|(?<=[a-z\d])(?=[A-Z])/u)
      .at(-1)
      ?.toLowerCase() ?? "",
  );

/**
 * Could this string be a key, id or URL handed out for the file? Anything
 * with a digit can be; a digit-free value counts when its field names an
 * identity (`{"key": "uploads/taylor-resume"}`), so a bucket or region name
 * elsewhere in the answer does not tie every later request to the file.
 */
function looksLikeToken(text: string, field: string | null): boolean {
  if (text.length < 6 || text.length > 2_000 || /\s/u.test(text)) return false;
  // Not a timestamp or a content type that any other request might repeat.
  if (/^\d{4}-\d{2}-\d{2}/u.test(text)) return false;
  if (
    /^(?:application|text|image|audio|video|font|model|multipart)\/[a-z0-9.+-]+$/iu.test(
      text,
    )
  )
    return false;
  return /\d/u.test(text) || (field !== null && namesIdentity(field));
}

/** Short strings an answer hands out that a later request may carry back. */
function tokensIn(
  value: unknown,
  into: string[] = [],
  depth = 0,
  field: string | null = null,
): string[] {
  if (typeof value === "string") {
    const text = value.trim();
    if (looksLikeToken(text, field)) {
      into.push(text.toLowerCase());
      // A presigned URL comes back as the URL of the storage request.
      try {
        const url = new URL(text);
        if (url.pathname.length >= 6) into.push(url.pathname.toLowerCase());
      } catch {
        // Not a URL.
      }
    }
  } else if (Array.isArray(value)) {
    for (const entry of value) tokensIn(entry, into, depth + 1, field);
  } else if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value))
      tokensIn(entry, into, depth + 1, key);
  }
  return into;
}

/** True when this request (or its redirect source) is a main-frame document navigation. */
function isMainFrameDocumentNavigation(page: Page, request: Request): boolean {
  try {
    if (
      typeof page.mainFrame === "function" &&
      typeof request.frame === "function" &&
      request.frame() !== page.mainFrame()
    ) {
      return false;
    }
  } catch {
    return false;
  }
  let current: Request | null = request;
  while (current) {
    if (
      (typeof current.isNavigationRequest === "function" &&
        current.isNavigationRequest()) ||
      (typeof current.resourceType === "function" &&
        current.resourceType() === "document")
    ) {
      return true;
    }
    current =
      typeof current.redirectedFrom === "function"
        ? current.redirectedFrom()
        : null;
  }
  return false;
}

/** Match passive page-side file metadata in request order, without touching traffic. */
async function observeRequestFiles(
  page: Page,
  record: UploadRecord,
  request: Request,
): Promise<void> {
  if (record.names.length || record.identity) return;
  const key = await request
    .frame()
    .evaluate(
      ({ url, method, sequence }) => {
        const entries = (window as unknown as Record<string, unknown>)
          .__nestorMutationResponses as
          | {
              url: string;
              method: string;
              bodyKey: string;
              observedBy?: number;
            }[]
          | undefined;
        const entry = entries?.find(
          (entry) =>
            entry.url === url &&
            entry.method === method &&
            (!entry.observedBy || entry.observedBy === sequence),
        );
        if (entry) {
          entry.observedBy = sequence;
          return entry.bodyKey;
        }
        return null;
      },
      {
        url: request.url(),
        method: request.method(),
        sequence: record.sequence ?? 0,
      },
    )
    .catch(() => null);
  if (!key) return;
  if (key.startsWith("bytes:")) {
    const parsedSize = Number(key.slice("bytes:".length));
    if (Number.isSafeInteger(parsedSize) && parsedSize > 0) {
      record.size ??= parsedSize;
      const selected = [...(given.get(page)?.values() ?? [])];
      if (selected.some((file) => file.size === parsedSize)) {
        record.carriesFile = true;
      }
    }
    return;
  }
  try {
    const parsed = JSON.parse(key) as unknown;
    if (
      Array.isArray(parsed) &&
      parsed[0] === "files" &&
      Array.isArray(parsed[1])
    ) {
      const entries = parsed[1] as unknown[];
      for (const part of entries)
        if (Array.isArray(part) && typeof part[1] === "string") {
          record.names = [...record.names, part[1].toLowerCase()];
          record.carriesFile = true;
          if (
            entries.length === 1 &&
            record.size === null &&
            typeof part[2] === "number" &&
            Number.isSafeInteger(part[2]) &&
            part[2] > 0
          ) {
            record.size = part[2];
          }
        }
    }
  } catch {
    /* A text or byte-only request has no file names. */
  }
}

async function settle(page: Page, record: UploadRecord, response: Response) {
  // Ordered by when the answer arrived, not by when its body was read.
  record.completedAt = ++answered;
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
          const sameEpochSelected = [...(given.get(page)?.values() ?? [])].filter(
            (file) => (file.navigationEpoch ?? 0) === currentEpoch,
          );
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
    record.completedAt = ++answered;
    notifyUploadActivity(page);
  });
}

/** The shared response inspection also sees errors in unrelated mutations. */
function refusesAttachment(body: unknown, name: string, depth = 0): boolean {
  if (depth > 8) return false;
  if (typeof body === "string")
    return (
      (body.toLowerCase().includes(name) ||
        /\b(?:file upload|upload|attachment|resume|file type|file size|invalid file|unsupported file|file too large|file exceeds)\b/iu.test(
          body,
        )) &&
      mutationResponseSaysError(body)
    );
  if (!body || typeof body !== "object") return false;
  return Object.entries(body as Record<string, unknown>).some(
    ([key, value]) => {
      const uploadField =
        /^(?:upload|uploaded|file|attachment|resume)(?:status|error|errors|errorCode|errorMessage|Result)?$/iu.test(
          key.replace(/[-_]/gu, ""),
        );
      return (
        (uploadField && mutationResponseSaysError({ [key]: value })) ||
        refusesAttachment(value, name, depth + 1)
      );
    },
  );
}

const ATTACHMENT_MENTION_RE =
  /\b(?:file\s*upload|upload(?:ed|ing)?|attachment|resume|curriculum\s+vitae|\bcv\b|file\s*type|file\s*size|invalid\s+(?:file|document)|unsupported\s+(?:file|document)|(?:file|document)\s+(?:too\s+large|exceeds|rejected|corrupt|invalid|failed)|virus|malware|infected|mime\s*type|extension|\.pdf|\.docx?)\b/iu;

const ATTACHMENT_KEY_TOKEN_RE =
  /^(?:upload|uploads|uploaded|uploading|file|files|filename|filesize|filetype|attachment|attachments|resume|resumes|cv)$/iu;

function keyMentionsAttachment(key: string): boolean {
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .split(/[^a-zA-Z0-9]+/u)
    .filter(Boolean);
  return tokens.some((token) => ATTACHMENT_KEY_TOKEN_RE.test(token));
}

function bodyMentionsAttachment(
  body: unknown,
  name: string,
  depth = 0,
): boolean {
  if (depth > 8 || body === null || body === undefined) return false;
  if (typeof body === "string") {
    return (
      (name.length > 0 && body.toLowerCase().includes(name)) ||
      ATTACHMENT_MENTION_RE.test(body)
    );
  }
  if (typeof body !== "object") return false;
  return Object.entries(body as Record<string, unknown>).some(
    ([key, value]) =>
      keyMentionsAttachment(key) ||
      bodyMentionsAttachment(value, name, depth + 1),
  );
}

/**
 * True when a non-carrier HTTP error body is a readable non-attachment form
 * refusal (e.g. an emailed security-code / verification prompt, anti-bot check,
 * or ordinary form-field validation error on a later wizard step such as phone,
 * address, or required answer fields) rather than an attachment refusal.
 * Never matches empty/unreadable bodies or any body that mentions/refuses an
 * attachment, file, upload, or resume.
 */
function isNonAttachmentFormRefusal(
  body: unknown,
  name: string,
  depth = 0,
): boolean {
  if (depth > 8 || body === null || body === undefined) return false;
  if (refusesAttachment(body, name) || bodyMentionsAttachment(body, name)) {
    return false;
  }
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (!trimmed) return false;
    return /\b(?:security code|verification code|emailed code|email verification|enter the code|check your email|one[- ]time (?:code|passcode)|verify your email|confirm your email|verification required|invalid (?:security |verification )?code|captcha|turnstile|validation|required field|field is required|invalid phone|phone number|postal code|zip code|country code|invalid value|must be selected|please enter|please select|please provide|cannot be blank)\b/iu.test(
      trimmed,
    );
  }
  if (typeof body !== "object") return false;
  return Object.entries(body as Record<string, unknown>).some(
    ([key, value]) =>
      /(?:security|verification|email|otp|captcha|turnstile).*code|security_code|verification_code|email_verification|validationerrors?|fielderrors?|invalidfields?|phone|address|country|postal|required/iu.test(
        key,
      ) || isNonAttachmentFormRefusal(value, name, depth + 1),
  );
}

/** The server's word on one chosen file; the module comment has the rules. */
function attachmentUploadEvidence(
  page: Page,
  file: Partial<FileIdentity>,
): Pick<RawApplyUpload, "network" | "requests"> | undefined {
  const records = ledgers
    .get(page)
    ?.filter(
      (record) =>
        !(record.request && isApplicationSubmitRequest(record.request)) &&
        (file.startedAfter === undefined ||
          (record.sequence ?? 0) > file.startedAfter),
    );
  const name = file.name?.trim().toLowerCase();
  if (!records || !name) return undefined;
  // A carrier is this file only by the permit's exact identity (field,
  // name, size, digest) when both sides have it, and by name otherwise;
  // never by size alone, which a cover letter can share.
  const isThisFile = (record: UploadRecord): boolean =>
    record.identity
      ? record.identity.name.toLowerCase() === name &&
        (file.sha256 === undefined ||
          (record.identity.sha256 === file.sha256 &&
            record.identity.size === file.size &&
            (file.field === undefined || record.identity.field === file.field)))
      : record.names.includes(name);
  const carriers = records.filter(
    (record) => record.carriesFile && isThisFile(record),
  );
  const mentions = records.filter(
    (record) =>
      !record.carriesFile &&
      name !== undefined &&
      name.length > 3 &&
      record.text.includes(name),
  );
  const tokens = [
    ...new Set([...carriers, ...mentions].flatMap((record) => record.tokens)),
  ];
  const linked = records.filter(
    (record) =>
      !carriers.includes(record) &&
      !mentions.includes(record) &&
      tokens.some(
        (token) => record.url.includes(token) || record.text.includes(token),
      ),
  );
  // A carrier the presign pointed at carries this file too.
  for (const record of linked)
    if (record.carriesFile && (!record.identity || isThisFile(record)))
      carriers.push(record);
  // A held-back mention never reached the site and says nothing.
  const group = [...new Set([...carriers, ...mentions, ...linked])].filter(
    (record) =>
      !record.blocked || carriers.includes(record) || linked.includes(record),
  );
  if (!group.length) return undefined;
  const requests = group.map((record) => {
    return {
      endpoint: record.endpoint,
      status: record.httpStatus ?? null,
      blocked: record.blocked,
      ...(record.guardRefusal ? { guardRefusal: record.guardRefusal } : {}),
    };
  });
  const evidence = (network: NonNullable<RawApplyUpload["network"]>) => ({
    network,
    requests,
  });
  if (group.some((record) => record.status === "pending"))
    return evidence("pending");
  const order = (record: UploadRecord) => record.completedAt ?? 0;
  const lastCarrier = [...carriers]
    .sort((left, right) => order(left) - order(right))
    .at(-1);
  if (lastCarrier?.status === "rejected") return evidence("rejected");
  const after = lastCarrier ? order(lastCarrier) : 0;
  if (
    group.some(
      (record) =>
        record.status === "rejected" &&
        order(record) > after &&
        (record.carriesFile ||
          (!record.aborted &&
            (record.httpStatus === undefined ||
              record.blocked ||
              refusesAttachment(record.refusalBody, name) ||
              (record.httpStatus >= 400 &&
                !(
                  lastCarrier?.status === "accepted" &&
                  isNonAttachmentFormRefusal(record.refusalBody, name)
                ))))),
    )
  )
    return evidence("rejected");
  if (lastCarrier?.status === "unconfirmed") return evidence("unconfirmed");
  return lastCarrier ? evidence("accepted") : undefined;
}

export function attachmentUploadOutcome(
  page: Page,
  file: Partial<FileIdentity>,
): RawApplyUpload["network"] {
  return attachmentUploadEvidence(page, file)?.network;
}

/**
 * Waits briefly for an async upload request started by `refs` to settle so the
 * post-upload page read sees the completed server verdict and rendered chip
 * on the first turn instead of returning `"pending"`. Returns immediately when
 * no upload starts, and never throws on slow/held servers.
 */
export async function waitForPendingUploadSettle(
  page: Page,
  refs: readonly string[],
  options?: number | { maxWaitMs?: number; startWaitMs?: number },
): Promise<boolean> {
  if (!ledgers.has(page) || page.isClosed()) return false;
  const maxWaitMs =
    typeof options === "number" ? options : (options?.maxWaitMs ?? 1_500);
  const initialStartWaitMs =
    typeof options === "number" ? 50 : (options?.startWaitMs ?? 50);
  const entries = refs
    .map((ref) => given.get(page)?.get(ref))
    .filter((entry): entry is FileIdentity => Boolean(entry));
  if (!entries.length) return false;

  const outcomes = () =>
    entries.map((entry) => attachmentUploadOutcome(page, entry));
  const isPending = () => outcomes().some((o) => o === "pending");
  const hasAnyOutcome = () => outcomes().some((o) => o !== undefined);
  const hasCorrelated = () =>
    refs.some((ref) => hasCorrelatedUploadActivity(page, ref));

  let waiters = settleWaiters.get(page);
  if (!waiters) settleWaiters.set(page, (waiters = new Set()));
  const pageWaiters = waiters;
  const waitForActivity = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        pageWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, Math.max(1, ms));
      pageWaiters.add(finish);
    });

  // Phase 1: wait briefly for async/delayed dropzone handlers (or presign -> PUT
  // handoffs) to start their correlated upload request.
  const startClock = Date.now();
  let startDeadline = startClock + initialStartWaitMs;
  while (!page.isClosed() && !hasAnyOutcome()) {
    if (hasCorrelated()) {
      startDeadline = Math.max(startDeadline, startClock + 400);
    }
    const remaining = startDeadline - Date.now();
    if (remaining <= 0) break;
    await waitForActivity(Math.min(remaining, 100));
  }
  if (page.isClosed() || !hasAnyOutcome()) return false;

  // Phase 2: wait for pending upload request(s) to settle, including a brief
  // presign -> carrier PUT handoff gap when a non-carrier mention resolves
  // before the follow-up storage PUT starts.
  const settleDeadline = Date.now() + maxWaitMs;
  let handoffDeadline: number | null = null;
  while (!page.isClosed()) {
    const remaining = settleDeadline - Date.now();
    if (remaining <= 0) break;
    if (isPending()) {
      handoffDeadline = null;
      await waitForActivity(Math.min(remaining, 150));
      continue;
    }
    if (!hasAnyOutcome() && hasCorrelated()) {
      handoffDeadline ??= Math.min(settleDeadline, Date.now() + 350);
      const handoffRemaining = handoffDeadline - Date.now();
      if (handoffRemaining <= 0) break;
      await waitForActivity(Math.min(handoffRemaining, 100));
      continue;
    }
    break;
  }
  if (!page.isClosed() && !isPending() && hasAnyOutcome()) {
    // Allow React/ATS dropzone state to commit the completed chip/status text.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return true;
  }
  return false;
}

/** Adds the server's word to every file control a page read found. */
export function withAttachmentUploadOutcomes(
  page: Page,
  raw: RawApplyPage,
): RawApplyPage {
  if (!ledgers.has(page)) return raw;
  const uploads = [...(given.get(page)?.values() ?? [])].flatMap((file) => {
    const network = attachmentUploadOutcome(page, file);
    return network ? [{ fileName: file.name, network }] : [];
  });
  return {
    ...raw,
    ...(uploads.length ? { uploads } : {}),
    controls: raw.controls.map((control) => {
      if (!control.upload) return control;
      // The file Nestor gave this control, with its exact identity; an
      // emptied input is judged by it too.
      // A ref is a position in this read: a row the form inserts above the
      // field moves it (workday replica, candidate 5). The input still
      // holding exactly one file Nestor gave on this page, by name and size,
      // is that file. Nothing here says the server kept it.
      const files = [...(given.get(page)?.values() ?? [])];
      const held = files.filter(
        (file) =>
          file.name === control.upload?.fileName &&
          file.size === control.upload.fileSize,
      );
      // Name and size choose only when nothing else could be meant: one file
      // Nestor gave, held by one input on the page.
      const holders = raw.controls.filter(
        (other) =>
          other.upload?.fileName === control.upload?.fileName &&
          other.upload?.fileSize === control.upload?.fileSize,
      );
      const direct = given.get(page)?.get(controlHandle(control));
      const directMatches =
        direct &&
        (!control.upload.fileName ||
          (direct.name === control.upload.fileName &&
            direct.size === control.upload.fileSize));
      const mine =
        (directMatches ? direct : undefined) ??
        (held.length === 1 && holders.length === 1 ? held[0] : undefined);
      const shown = control.upload.fileName;
      const file =
        mine && (!shown || shown.toLowerCase() === mine.name.toLowerCase())
          ? mine
          : shown
            ? {
                name: shown,
                ...(control.upload.fileSize
                  ? { size: control.upload.fileSize }
                  : {}),
              }
            : undefined;
      const evidence = file ? attachmentUploadEvidence(page, file) : undefined;
      return {
        ...control,
        upload: {
          ...control.upload,
          ...(mine
            ? { selectedFileName: mine.name, selectedFileSize: mine.size }
            : {}),
          ...evidence,
        },
      };
    }),
  };
}
