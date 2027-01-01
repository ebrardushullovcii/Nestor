import path from "node:path";
import type { CandidateAssetKind } from "@nestor/contracts";

export const supportedMimeByKind: Record<
  CandidateAssetKind,
  ReadonlySet<string>
> = {
  resume: new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
  ]),
  cover_letter: new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
  ]),
  application_response: new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
  ]),
  portfolio: new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "image/jpeg",
    "image/png",
    "image/webp",
    "text/plain",
  ]),
  work_sample: new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "image/jpeg",
    "image/png",
    "image/webp",
    "text/plain",
  ]),
  transcript: new Set([
    "application/pdf",
    "text/plain",
    "text/vtt",
    "application/x-subrip",
  ]),
  certificate: new Set([
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/webp",
  ]),
  image: new Set(["image/jpeg", "image/png", "image/webp"]),
  other: new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "image/jpeg",
    "image/png",
    "image/webp",
    "text/plain",
    "text/vtt",
    "application/x-subrip",
  ]),
};

/** File extensions a person would recognise, per stored media type. */
const FILE_TYPE_NAMES: Readonly<Record<string, string>> = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "DOCX",
  "text/plain": "plain text (TXT, MD, CSV)",
  "text/vtt": "VTT",
  "application/x-subrip": "SRT",
  "image/jpeg": "JPG",
  "image/png": "PNG",
  "image/webp": "WEBP",
};

/**
 * The file types one category accepts, written the way a person would say
 * them. Choosing "Certificate" and picking a .txt used to fail with the raw
 * storage sentence, which never said what would have worked.
 */
export function describeAcceptedFileTypes(kind: CandidateAssetKind): string {
  const names = [...supportedMimeByKind[kind]].map(
    (mime) => FILE_TYPE_NAMES[mime] ?? mime,
  );
  if (names.length <= 1) {
    return names[0] ?? "no file types";
  }
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export class CandidateAssetLibraryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CandidateAssetLibraryError";
  }
}

function hasPrefix(bytes: Buffer, prefix: readonly number[]) {
  return prefix.every((value, index) => bytes[index] === value);
}

function isValidUtf8Text(bytes: Buffer) {
  const text = bytes.toString("utf8");
  return !text.includes("\u0000") && !text.includes("\uFFFD");
}

export function detectMime(bytes: Buffer, originalName: string): string | null {
  const extension = path.extname(originalName).toLowerCase();
  if (
    extension === ".pdf" &&
    bytes.subarray(0, 5).toString("ascii") === "%PDF-"
  ) {
    return "application/pdf";
  }
  if (extension === ".png" && hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47])) {
    return "image/png";
  }
  if (extension === ".jpg" || extension === ".jpeg") {
    return hasPrefix(bytes, [0xff, 0xd8, 0xff]) ? "image/jpeg" : null;
  }
  if (
    extension === ".webp" &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (extension === ".docx" && hasPrefix(bytes, [0x50, 0x4b])) {
    const zipDirectory = bytes.toString("latin1");
    if (
      zipDirectory.includes("[Content_Types].xml") &&
      zipDirectory.includes("word/")
    ) {
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    }
    return null;
  }
  if ([".txt", ".md", ".csv"].includes(extension) && isValidUtf8Text(bytes)) {
    return "text/plain";
  }
  if (extension === ".vtt" && isValidUtf8Text(bytes)) return "text/vtt";
  if (extension === ".srt" && isValidUtf8Text(bytes))
    return "application/x-subrip";
  return null;
}

export function createExtractedTextMetadata(
  bytes: Buffer,
  mime: string,
  createdAt: string,
) {
  if (!mime.startsWith("text/") && mime !== "application/x-subrip") return null;
  return {
    status: "ready" as const,
    characterCount: [...bytes.toString("utf8")].length,
    language: null,
    extractedAt: createdAt,
  };
}
