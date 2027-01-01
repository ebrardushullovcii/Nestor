import { traceSafe } from "@nestor/core/run-trace";

export function isTextOrFormContentType(contentType: string): boolean {
  return (
    contentType.includes("json") ||
    contentType.includes("x-www-form-urlencoded") ||
    contentType.startsWith("text/")
  );
}

export function inspectPostDataEntries(entries: unknown): {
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

export function headerValue(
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

export function extractMultipartFilenames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(
    /filename(\*)?=("[^"\r\n]*"|[^;\r\n]+)/giu,
  )) {
    const decoded = decodeFilename(match[2] ?? "", match[1] === "*");
    if (decoded) names.add(decoded.toLowerCase());
  }
  return [...names];
}

export function safeEndpoint(url: URL): string {
  const clean = String(traceSafe(url.origin + url.pathname));
  return `${url.host}${clean.slice(url.origin.length) || "/"}`;
}
