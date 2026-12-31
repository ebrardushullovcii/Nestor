import type { Page, Request } from "playwright";
import { type UploadRecord, given, order } from "./ledger-state";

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

export function fileNamesIn(body: Buffer): string[] {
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
  record.sequence = ++order.sent;
  records.push(record);
  return record;
}

export function track(
  records: UploadRecord[],
  request: Request,
): UploadRecord | null {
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
export function tokensIn(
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
export function isMainFrameDocumentNavigation(
  page: Page,
  request: Request,
): boolean {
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
export async function observeRequestFiles(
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
