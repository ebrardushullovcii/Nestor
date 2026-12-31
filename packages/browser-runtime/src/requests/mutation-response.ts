import type { ApplyRequestPermit } from "@nestor/contracts";
const refusal =
  /(?<![\p{L}\p{N}])(?:fail(?:ed|ure|s)?|reject(?:ed|s)?|den(?:y|ied)|forbidden|invalid|unsupported|unsuccessful|not (?:allowed|accepted|supported|permitted|successful|saved|uploaded|complete(?:d)?|valid)|too (?:large|big)|exceed(?:s|ed)?|errors?|could ?n[o']t|cannot|unable|fehlgeschlagen|abgelehnt|ungültig|nicht (?:erfolgreich|gespeichert|erlaubt))(?![\p{L}\p{N}])/iu;
const noError =
  /^(?:none|null|nil|false|no|0|(?:no|zero|0)\s+errors?|without\s+errors?)$/iu;

function refuses(text: string): boolean {
  const wording = text
    .normalize("NFKC")
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replace(/&(?:nbsp|#160);/giu, " ")
    .replace(/[_-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(
      /\b(?:no|without|zero|0)\s+(?:(?:any|further)\s+)?(?:errors?|failures?|rejections?|invalid(?:\s+fields?)?)\b/giu,
      " ",
    )
    .replace(/\b(?:errors?|failures?)\s*[:=]?\s*(?:none|zero|0)\b/giu, " ");
  return refusal.test(wording);
}
function presentError(value: unknown): boolean {
  if (typeof value === "string")
    return !!value.trim() && !noError.test(value.trim());
  if (typeof value === "number") return value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  return (
    value === true ||
    (!!value && typeof value === "object" && Object.keys(value).length > 0)
  );
}
const errorStatus = (value: unknown) =>
  typeof value === "number"
    ? value >= 400
    : typeof value === "string" &&
      /^\d{3}$/u.test(value.trim()) &&
      Number(value) >= 400;

/** Inspect every nesting key; a success status cannot override a refusal. */
export function mutationResponseSaysError(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (depth === 0 && (value === false || value === 0)) return true;
  if (typeof value === "string") return refuses(value);
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value))
    return value.some((entry) => mutationResponseSaysError(entry, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(
    ([name, item]) => {
      const key = name.replace(/[-_\s]/gu, "").toLowerCase();
      if (
        /(?:errors?|errorcode|errormessage)$/u.test(key) &&
        presentError(item)
      )
        return true;
      if (
        /^(?:success|ok|uploaded|valid|saved|accepted)$/u.test(key) &&
        item === false
      )
        return true;
      if (
        (key === "status" || key === "statuscode") &&
        (errorStatus(item) || (typeof item === "string" && refuses(item)))
      )
        return true;
      return mutationResponseSaysError(item, depth + 1);
    },
  );
}

function withinInspectionDepth(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object") return true;
  if (depth > 8) return false;
  return Object.values(value).every((entry) =>
    withinInspectionDepth(entry, depth + 1),
  );
}

export type MutationResponseJudgment = "accepted" | "refused" | "unconfirmed";
export interface MutationResponseInspection {
  judgment: MutationResponseJudgment;
  /** Compatibility for callers: unconfirmed never counts as accepted. */
  accepted: boolean;
  body: unknown;
}
const result = (
  judgment: MutationResponseJudgment,
  body: unknown = null,
): MutationResponseInspection => ({
  judgment,
  accepted: judgment === "accepted",
  body,
});

/** Compatibility alias; the fence and response reader share the contracts type. */
export type MutationResponsePermit = ApplyRequestPermit;
export interface MutationResponseConfirmation {
  permit: ApplyRequestPermit;
}
interface InspectableMutationResponse {
  status(): number;
  headers(): Record<string, string>;
  text(): Promise<string>;
  url?: () => string;
  request?: () => MutationResponsePermit["authorizedCarrier"];
}
const FILE_CONTEXT_CONTAINER_KEY_RE =
  /^(?:uploads?|files?|attachments?|resumeattachments?|documents?|resumes?)$/u;

const FILE_METADATA_SIBLING_KEY_RE =
  /^(?:filename|originalfilename|storedfilename|filesize|fileextension|fileurl|downloadurl|attachmenturl)$/u;

const FILE_MEDIA_TYPE_KEY_RE = /^(?:contenttype|mimetype|mediatype)$/u;

const UPLOAD_FILE_MEDIA_TYPE_RE =
  /^(?:application\/(?:pdf|msword|rtf|octet-stream|vnd\.(?:openxmlformats-officedocument|ms-word|oasis\.opendocument))|text\/(?:plain|rtf)|image\/(?:png|jpeg|jpg|webp|gif|tiff|bmp))(?:$|;)/iu;

function hasFileMetadataSibling(value: Record<string, unknown>): boolean {
  return Object.entries(value).some(([name, item]) => {
    const key = name.replace(/[-_\s]/gu, "").toLowerCase();
    if (FILE_METADATA_SIBLING_KEY_RE.test(key)) {
      if (typeof item === "string") return item.trim().length > 0;
      if (typeof item === "number") return Number.isFinite(item) && item > 0;
      return false;
    }
    if (FILE_MEDIA_TYPE_KEY_RE.test(key) && typeof item === "string") {
      return UPLOAD_FILE_MEDIA_TYPE_RE.test(item.trim());
    }
    return false;
  });
}

function uploadReceipt(
  value: unknown,
  depth = 0,
  fileContext = false,
): boolean {
  if (depth > 8 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((entry) => uploadReceipt(entry, depth + 1, fileContext));
  }
  const record = value as Record<string, unknown>;
  const inFileContext = fileContext || hasFileMetadataSibling(record);
  const token = (item: unknown) =>
    typeof item === "number"
      ? Number.isSafeInteger(item) && item > 0
      : typeof item === "string" &&
        /^[\w./:%?&#=+~-]+$/u.test(item) &&
        !/^(?:none|null|false|unknown|pending|0)$/iu.test(item);
  return Object.entries(record).some(([name, item]) => {
    const key = name.replace(/[-_\s]/gu, "").toLowerCase();
    if (
      ([
        "uploadid",
        "fileid",
        "attachmentid",
        "documentid",
        "blobid",
        "assetid",
        "key",
      ].includes(key) ||
        /^(?:upload|file|attachment|document|resume)storageid$/u.test(key) ||
        ((key === "id" || key === "wid" || key === "uuid") && inFileContext) ||
        (key === "location" &&
          typeof item === "string" &&
          /^https?:\/\//u.test(item))) &&
      token(item)
    )
      return true;
    return uploadReceipt(
      item,
      depth + 1,
      FILE_CONTEXT_CONTAINER_KEY_RE.test(key),
    );
  });
}

const PENDING_STATE =
  /^(?:pending|queued|allocated|initiated|reserved|processing|in[-_\s]?progress|uploading|waiting|started|scheduled)$/iu;

/** Whether an answer says its upload has not finished yet. */
function uploadStillPending(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== "object") return false;
  return Object.entries(value).some(([name, item]) => {
    const key = name.replace(/[-_\s]/gu, "").toLowerCase();
    if (
      ["status", "state", "uploadstatus", "uploadstate", "phase"].includes(
        key,
      ) &&
      typeof item === "string" &&
      PENDING_STATE.test(item.trim())
    )
      return true;
    if (key === "complete" || key === "completed" || key === "done")
      if (item === false) return true;
    return uploadStillPending(item, depth + 1);
  });
}

function parseLengthFramedJson(
  stripped: string,
): { ok: true; body: unknown } | { ok: false } {
  if (!/^\d+\r?\n/u.test(stripped)) return { ok: false };
  const frames: unknown[] = [];
  let pos = 0;
  while (pos < stripped.length) {
    while (pos < stripped.length && /\s/u.test(stripped[pos] ?? "")) pos += 1;
    if (pos >= stripped.length) break;
    const header = /^(\d+)\r?\n/u.exec(stripped.slice(pos));
    if (!header?.[1]) return { ok: false };
    const declaredLen = Number(header[1]);
    pos += header[0].length;
    let parsedFrame: { value: unknown; nextPos: number } | null = null;
    if (
      Number.isSafeInteger(declaredLen) &&
      declaredLen > 0 &&
      pos + declaredLen <= stripped.length
    ) {
      const candidate = stripped.slice(pos, pos + declaredLen).trim();
      const after = stripped.slice(pos + declaredLen);
      if (
        (candidate.startsWith("{") || candidate.startsWith("[")) &&
        (!after || /^(?:\r?\n|\s*$)/u.test(after))
      ) {
        try {
          parsedFrame = {
            value: JSON.parse(candidate),
            nextPos: pos + declaredLen,
          };
        } catch {
          // Byte-length vs UTF-16 length mismatch or approximate count: try line boundaries.
        }
      }
    }
    if (!parsedFrame) {
      let scan = pos;
      while (scan <= stripped.length) {
        const nl = stripped.indexOf("\n", scan);
        const end = nl === -1 ? stripped.length : nl;
        const candidate = stripped.slice(pos, end).trim();
        const nextPos = nl === -1 ? stripped.length : nl + 1;
        const after = stripped.slice(nextPos).trimStart();
        if (
          (candidate.startsWith("{") || candidate.startsWith("[")) &&
          (!after || /^\d+\r?\n/u.test(after))
        ) {
          try {
            parsedFrame = { value: JSON.parse(candidate), nextPos };
            break;
          } catch {
            // Frame spans multiple lines; continue to next newline.
          }
        }
        if (nl === -1) break;
        scan = nl + 1;
      }
    }
    if (!parsedFrame) return { ok: false };
    frames.push(parsedFrame.value);
    pos = parsedFrame.nextPos;
  }
  if (frames.length === 0) return { ok: false };
  return { ok: true, body: frames.length === 1 ? frames[0] : frames };
}

function parseMutationJsonBody(
  text: string,
): { ok: true; body: unknown } | { ok: false } {
  const stripped = text
    .trimStart()
    .replace(
      /^(?:\)\]\}'\r?\n|while\s*\(\s*1\s*\)\s*;\s*|for\s*\(\s*;\s*;\s*\)\s*;\s*)/u,
      "",
    )
    .trimStart();
  if (!stripped) return { ok: false };
  try {
    return { ok: true, body: JSON.parse(stripped) };
  } catch {
    return parseLengthFramedJson(stripped);
  }
}

/** Describe a server response. This does not authorize, alter, or block a request. */
export async function inspectMutationResponse(
  response: InspectableMutationResponse,
  confirmation?: MutationResponseConfirmation,
): Promise<MutationResponseInspection> {
  const status = response.status(),
    headers = response.headers();
  if (status < 200 || status >= 300)
    return result(status >= 400 ? "refused" : "unconfirmed");
  void confirmation;
  const upload = true;
  // 202 and its kin: the storage took the request, not yet the file.
  if (status !== 200 && status !== 201 && status !== 204)
    return result("unconfirmed");
  // S3 answers a finished POST with an empty 204, and a finished PutObject
  // with an empty 200 and the object's ETag.
  const empty = Number(headers["content-length"] ?? 0) === 0;
  if (status === 204)
    return result(upload && empty ? "accepted" : "unconfirmed");
  const text = await response.text().catch(() => null);
  if (text !== null && !text.trim() && status === 200 && headers.etag?.trim())
    return result(upload ? "accepted" : "unconfirmed");
  if (text === null || !text.trim()) return result("unconfirmed");
  const parsed = parseMutationJsonBody(text);
  if (parsed.ok) {
    const body = parsed.body;
    if (mutationResponseSaysError(body)) return result("refused", body);
    if (!withinInspectionDepth(body)) return result("unconfirmed", body);
    // A handle for an upload that is still pending, queued or allocated is
    // not a finished one.
    if (uploadStillPending(body)) return result("unconfirmed", body);
    return result(
      upload && uploadReceipt(body) ? "accepted" : "unconfirmed",
      body,
    );
  }
  if (/<(?:[\w.-]+:)?Error(?:\s|>|\/)/iu.test(text) || refuses(text))
    return result("refused", text);
  const xml = text.trim().replace(/^<\?xml[^>]*>\s*/iu, "");
  const postResponse =
    /^<(?:[\w.-]+:)?PostResponse(?:\s[^>]*)?>[\s\S]*<\/(?:[\w.-]+:)?PostResponse>\s*$/iu.test(
      xml,
    );
  return result(upload && postResponse ? "accepted" : "unconfirmed", text);
}
