import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ResumeRenderDocument } from "@nestor/contracts";
import { buildResumeDocxParts } from "@nestor/job-finder/resumes";

const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const DETERMINISTIC_ZIP_DATE = new Date("2000-01-01T00:00:00Z");

/**
 * Packs a prepared resume document into an OOXML `.docx` Buffer.
 * Lazily imports `jszip` so desktop main-process startup stays free of it.
 */
export async function buildResumeDocxBuffer(
  document: ResumeRenderDocument,
): Promise<Buffer> {
  const { default: JSZip } = await import("jszip");
  const parts = buildResumeDocxParts(document);
  const zip = new JSZip();

  for (const [partPath, xml] of Object.entries(parts)) {
    zip.file(partPath, xml, { date: DETERMINISTIC_ZIP_DATE });
  }
  zip.forEach((_name, entry) => {
    entry.date = DETERMINISTIC_ZIP_DATE;
  });

  return zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    mimeType: DOCX_MIME_TYPE,
  });
}

/** Writes a prepared resume document to `targetPath` as a valid `.docx` file. */
export async function writeResumeDocxFile(
  document: ResumeRenderDocument,
  targetPath: string,
): Promise<string> {
  const buffer = await buildResumeDocxBuffer(document);
  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, buffer);
  return targetPath;
}
